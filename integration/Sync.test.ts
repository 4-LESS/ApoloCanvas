import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { LiveSyncCoordinator as CanvasBridge } from '../src/sync/LiveSyncCoordinator.ts';
import { EmbeddedLiveSyncHub } from '../../apolo-live-sync/src/embeddedHub.ts';
import { deriveSpaceCredentials } from '../../apolo-live-sync/src/auth.ts';
import { DocumentSession } from '../src/engine/document/DocumentSession.ts';

const hook = registerHooks({resolve(name, context, next) {
    if (name !== 'obsidian') return next(name, context);
    return { shortCircuit:true, url:'data:text/javascript,export class MarkdownView{} export class Notice{} export const Platform={isDesktopApp:false}' };
}});
const { LiveSyncCoordinator } = await import('../../apolo-live-sync/src/coordinator.ts');
hook.deregister();

async function until(check: () => boolean, label: string) {
    const end = Date.now() + 4000;
    while (!check()) {
        if (Date.now() > end) throw new Error(label);
        await new Promise(resolve => setTimeout(resolve, 10));
    }
}

function device() {
    const events = new Map();
    const view = {file:{path:'A.md'},editor:{}, saves:0, requestSave(){this.saves++;}};
    const app:any = {vault:{adapter:{}},plugins:{plugins:{}},workspace:{
        on(name, fn){events.set(name,fn); return name;}, offref(name){events.delete(name);},
        getActiveViewOfType:()=>view,
    }};
    const sync = new LiveSyncCoordinator(app,()=>({setText(){},addClass(){},addEventListener(){}} as any));
    let doc = new DocumentSession();
    let path = view.file.path;
    let writes = 0;
    const host:any = {
        schedulePaint(){}, publishHistory(){}, querySpaceBlocks:()=>[], enqueuePersistence(){ writes++; },
        isFocusMode:()=>false, getContentGeometry:()=>({width:800,left:0}), getBlockPositionCacheEntries:()=>[],
    };
    const owner = {
        createLiveSyncBridge:()=>({getDocument:()=>doc.document, requestLiveRepaint(){},
            getFocusedBoxId:()=>null, applyRemoteMutations(){}}),
        attachLiveSync(value){doc.attachLiveSync(value,host);},
    };
    const canvas = new CanvasBridge({app:()=>app,controller:()=>owner as any,mountedMode:()=> 'source',mountedFilePath:()=>path});
    return {sync,canvas,view,get doc(){return doc;},get writes(){return writes;},
        enable(){ app.plugins.plugins['apolo-live-sync'] = sync; events.get('apolo-live-sync:ready')?.(sync.api); },
        disable(){events.get('apolo-live-sync:unload')?.();delete app.plugins.plugins['apolo-live-sync'];},
        async select(next){
            view.file={path:next};
            doc=new DocumentSession();
            path=next;
            await canvas.bindActiveNoteToLiveSync(view as any,view.file as any);
        },
        join(){return sync.bindActiveView(view as any,view.file as any);},
        persist(){doc.persistSoon(host);},
    };
}

test('real loopback hub, both plugin load orders, cross-note transition, writer and unload',async t=>{
    const creds=await deriveSpaceCredentials('test','fixture passphrase');
    const hub=new EmbeddedLiveSyncHub({host:'127.0.0.1',port:0,token:creds.authToken,spaceId:creds.spaceId,
        hostDeviceId:'pc',hostDeviceName:'PC',quiet:true});
    const info=await hub.start();
    const pc=device(), tab=device();
    const previous=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
    t.after(async()=>{
        for (const d of [pc,tab]) {d.canvas.destroy();await d.sync.disconnect(true);}
        await hub.stop();
        if(previous) Object.defineProperty(globalThis,'localStorage',previous);
        else Reflect.deleteProperty(globalThis,'localStorage');
    });
    let id='pc';
    Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
        getItem:()=>JSON.stringify({manualHubUrl:info.loopbackUrl,manualToken:creds.authToken,
            deviceId:id,deviceName:id,preferWriter:id==='pc'}),setItem(){},
    }});
    pc.canvas.start();pc.enable();
    await pc.sync.connect(true);
    await until(()=>!!pc.doc.liveSync,'PC join');
    id='tab';
    tab.enable();await tab.sync.connect(true);
    await until(()=>!!tab.sync.api.getContext().currentNoteId,'standalone Sync join');
    tab.canvas.start();
    await until(()=>!!tab.doc.liveSync?.shouldSuppressVaultWrites,'guest role');
    assert.equal(tab.doc.liveSync.noteId,pc.doc.liveSync.noteId);
    tab.persist();tab.view.requestSave();
    assert.equal(tab.writes,0);assert.equal(tab.view.saves,0);
    tab.doc.liveSync.emitLocalBoxMeta('boxA',{height:360});
    await until(()=>pc.doc.document.boxes?.boxA?.height===360,'box metadata relay');
    tab.doc.liveSync.claimWriterRole();
    await until(()=>tab.doc.liveSync?.isWriter && pc.doc.liveSync?.shouldSuppressVaultWrites,'writer transfer');
    pc.doc.liveSync.claimWriterRole();
    await until(()=>pc.doc.liveSync?.isWriter && tab.doc.liveSync?.shouldSuppressVaultWrites,'writer restored');
    const old=tab.doc.liveSync;
    await tab.select('B.md');
    assert.equal(tab.doc.liveSync,null);
    await tab.join();
    await until(()=>tab.doc.liveSync?.notePath==='B.md','B joined');
    old.emitLocalBoxMeta('stale',{height:400});
    await tab.select('A.md');await tab.join();
    await until(()=>tab.doc.liveSync?.notePath==='A.md','A rejoined');
    assert.equal(pc.doc.document.boxes?.stale,undefined);
    tab.disable();
    assert.equal(tab.doc.liveSync,null);
    await tab.sync.disconnect(true);
    tab.view.requestSave();assert.equal(tab.view.saves,1);
    tab.persist();assert.equal(tab.writes,1);
    pc.canvas.destroy();
    assert.equal(pc.sync.isConnected,true);
});
