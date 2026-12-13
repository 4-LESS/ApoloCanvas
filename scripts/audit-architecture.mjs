import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';

const source = resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? 'src');
const files = ts.sys.readDirectory(source, ['.ts']).map(file => resolve(file));
const edges = new Map();
const hosts = {};
const controller = 'engine/CanvasController.ts';
const relativeName = file => relative(source, file).replaceAll('\\', '/');
for (const file of files) {
    const text = readFileSync(file, 'utf8');
    const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    // Use emitted ES modules to exclude erased imports, including implicit type-only imports.
    const js = ts.transpileModule(text, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const imports = ts.createSourceFile(file, js, ts.ScriptTarget.Latest).statements
        .map(node => node.moduleSpecifier?.text).filter(name => name?.startsWith('.'));
    edges.set(file, imports.map(name => {
        const target = ts.resolveModuleName(name, file, { moduleResolution: ts.ModuleResolutionKind.Bundler }, ts.sys);
        if (!target.resolvedModule) throw Error('Unresolved import ' + name + ' from ' + file);
        return resolve(target.resolvedModule.resolvedFileName);
    }));
    for (const node of ast.statements) {
        if (ts.isInterfaceDeclaration(node) && node.name.text.endsWith('Host')) {
            hosts[node.name.text] = node.members.length;
        }
        if (!ts.isClassDeclaration(node) || node.name?.text !== 'CanvasController') continue;
        const methods = node.members.filter(ts.isMethodDeclaration);
        const delegates = methods.filter(m => m.body?.statements.length === 1 &&
            /^(return )?this\.(docSession|renderer|editorAdapter|camera|focus|gestureInput)\.\w+\(/.test(m.body.statements[0].getText()));
        console.log(controller, {
            lines: text.trimEnd().split('\n').length, methods: methods.length,
            properties: node.members.filter(ts.isPropertyDeclaration).length,
            accessors: node.members.filter(ts.isAccessor).length,
            delegates: delegates.length, localImports: ast.statements.filter(s => s.moduleSpecifier?.text.startsWith('.')).length,
        });
    }
}
console.log('Host members', hosts);
const visited = new Set();
const cycles = [];
function visit(file, path = []) {
    if (path.includes(file)) {
        cycles.push([...path.slice(path.indexOf(file)), file].map(relativeName));
        return;
    }
    if (visited.has(file)) return;
    visited.add(file);
    for (const next of edges.get(file) ?? []) visit(next, [...path, file]);
}
for (const file of files) visit(file);
console.log('Static runtime cycles', cycles);
if (cycles.length) process.exitCode = 1;

if (process.argv.includes('--graphify')) {
    const cwd = mkdtempSync(join(tmpdir(), 'apolo-graph-'));
    cpSync(source, join(cwd, 'src'), { recursive: true });
    execFileSync('graphify', ['extract', '.', '--code-only', '--exclude', 'main.js', '--out', '.'], { cwd, stdio: 'inherit' });
    const path = join(cwd, 'graphify-out', 'graph.json');
    const { nodes, links } = JSON.parse(readFileSync(path, 'utf8'));
    console.log(path, nodes.length, 'nodes', links.length, 'edges');
    const classes = nodes.filter(n => n._callable_class && n.source_file.startsWith('src/engine/'));
    if (!classes.some(n => n.label === 'CanvasController')) throw Error('Missing controller in graph');
    const ranked = classes.map(n => {
        const incident = links.filter(e => e.source === n.id || e.target === n.id);
        return { name: n.label, degree: incident.length, methods: incident.filter(e => e.relation === 'method').length };
    }).sort((a, b) => b.degree - a.degree);
    console.table(ranked.filter(row => row.degree >= 10));
}
