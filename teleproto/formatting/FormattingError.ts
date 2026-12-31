export class FormattingError extends Error {
    readonly code = 400;

    constructor(message: string) {
        super(message);
        this.name = "FormattingError";
    }
}

export function ifValid<T>(read: () => T): T | undefined {
    try {
        return read();
    } catch (error) {
        if (error instanceof FormattingError) return undefined;
        throw error;
    }
}
