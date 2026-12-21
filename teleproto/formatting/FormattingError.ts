export class FormattingError extends Error {
    readonly code = 400;

    constructor(message: string) {
        super(message);
        this.name = "FormattingError";
    }
}
