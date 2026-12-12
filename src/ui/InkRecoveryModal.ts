import { App, Modal, Notice, Setting } from 'obsidian';
import type { InkRecovery } from '../io/InkRecovery.ts';
import type { RecoveryRecord } from '../io/RecoveryJournal.ts';

/** Never replace a changed note. Closing this dialog leaves its local checkpoints intact. */
export class InkRecoveryModal extends Modal {
    private readonly recovery: InkRecovery;
    private readonly onRecovered: (original: string) => Promise<void>;
    private readonly onDismiss: () => void;
    private closed = false;
    private busy = false;

    constructor(app: App, recovery: InkRecovery, onRecovered: (original: string) => Promise<void>, onDismiss: () => void) {
        super(app);
        this.recovery = recovery;
        this.onRecovered = onRecovered;
        this.onDismiss = onDismiss;
    }

    override onOpen(): void {
        this.setTitle('Recuperar tinta local');
        this.contentEl.createEl('p', {
            text: 'Estas revisiones no tienen confirmación de guardado. Puedes volver a verlas con «Revisar tinta recuperable».',
        });
        void this.showRecords();
    }

    private async showRecords(): Promise<void> {
        try {
            const records = await this.recovery.list();
            if (this.closed) return;
            if (!records.length) {
                new Notice('Apolo Canvas: no hay revisiones por recuperar.');
                this.close();
                return;
            }
            const list = this.contentEl.createDiv();
            new Setting(this.contentEl).addButton(button => button
                .setButtonText('Decidir después')
                .onClick(() => this.close()));
            for (const record of records) {
                const safe = await this.recovery.canRestore(record);
                if (this.closed) return;
                const detail = safe ? 'Los archivos coinciden con la base de esta edición.'
                    : 'El contenido cambió o no se pudo confirmar su origen. El original se conservará.';
                const row = new Setting(list).setName(record.path).setDesc(
                    new Date(record.savedAt).toLocaleString() + ' · ' + record.document.elements.length + ' elementos. ' + detail,
                );
                if (safe) {
                    row.addButton(button => button.setButtonText('Restaurar aquí')
                        .onClick(() => this.restore(record, 'original')));
                }
                row.addButton(button => button.setButtonText('Crear copia').setCta()
                    .onClick(() => this.restore(record, 'copy')));
            }
        } catch (error) {
            console.error('[ApoloCanvas] Recovery read failed:', error);
            new Notice('Apolo Canvas: no se pudieron leer las revisiones locales.', 0);
            this.close();
        }
    }

    private async restore(record: RecoveryRecord, destination: 'original' | 'copy'): Promise<void> {
        if (this.busy || this.closed) return;
        this.busy = true;
        this.contentEl.setAttribute('aria-busy', 'true');
        try {
            const path = await this.recovery.recover(record, destination);
            new Notice('Apolo Canvas: tinta recuperada en ' + path);
            if (!this.closed) await this.onRecovered(record.path);
            this.close();
        } catch (error) {
            console.error('[ApoloCanvas] Recovery failed:', error);
            new Notice('Apolo Canvas: no se completó la recuperación. Revisa las copias locales.', 0);
        } finally {
            this.busy = false;
            this.contentEl.removeAttribute('aria-busy');
        }
    }

    override onClose(): void {
        this.closed = true;
        this.onDismiss();
        this.contentEl.empty();
    }
}
