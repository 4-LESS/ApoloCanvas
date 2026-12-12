import { BUILD, buildLabel } from '../diagnostics/BuildInfo.ts';
import { App, Modal, Notice, Setting } from 'obsidian';

export class DiagnosticsModal extends Modal {
    private readonly report: object;

    constructor(app: App, metrics: object) {
        super(app);
        this.report = { ...BUILD, orientation: window.innerWidth >= window.innerHeight ? 'horizontal' : 'vertical',
            viewport: [window.innerWidth, window.innerHeight], pixelRatio: window.devicePixelRatio, metrics };
    }

    onOpen(): void {
        this.setTitle(buildLabel);
        this.contentEl.createEl('p', { text: 'Máximo de 600 muestras por serie. FPS de animación, latencia de software y memoria estimada de lienzos. El informe se copia solo al pulsar el botón.' });
        this.contentEl.createEl('p', { text: 'Las duraciones se superponen. Una espera de guardado puede incluir dibujo, cálculo y acceso al disco.' });
        const field = (label: string, placeholder: string) => {
            const row = new Setting(this.contentEl).setName(label);
            const el = row.controlEl.createEl('input', { type: 'text', placeholder });
            el.maxLength = 60;
            return el;
        };
        const device = field('Dispositivo', 'Galaxy Tab S10');
        const hz = field('Frecuencia activa (Hz)', '60 o 120');
        const scene = field('Escena y pasada', 'Mixta · 1');
        const preview = this.contentEl.createEl('textarea');
        preview.readOnly = true;
        preview.rows = 8;
        preview.style.width = '100%';
        const render = () => {
            preview.value = JSON.stringify({ device: device.value, hz: hz.value, scene: scene.value, ...this.report }, null, 2);
        };
        for (const input of [device, hz, scene]) input.oninput = render;
        render();
        new Setting(this.contentEl).addButton(btn => btn.setButtonText('Copiar informe').setCta().onClick(async () => {
            render();
            try {
                await navigator.clipboard.writeText(preview.value);
                new Notice('Informe copiado.');
            } catch {
                preview.focus();
                preview.select();
                new Notice('Usa Copiar sobre el texto seleccionado.');
            }
        }));
    }

    onClose(): void { this.contentEl.empty(); }
}