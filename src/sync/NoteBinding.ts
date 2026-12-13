/** Only the latest room lookup may attach, even when a path is reopened. */
export class NoteBinding {
    private generation = 0;

    cancel(): void {
        this.generation++;
    }

    begin(): number {
        return ++this.generation;
    }

    isCurrent(request: number): boolean {
        return this.generation === request;
    }
}
