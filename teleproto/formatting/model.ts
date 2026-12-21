export type PlainEntityType =
    | "mention"
    | "hashtag"
    | "botCommand"
    | "url"
    | "email"
    | "bold"
    | "italic"
    | "code"
    | "phone"
    | "cashtag"
    | "underline"
    | "strike"
    | "bankCard"
    | "spoiler"
    | "tonAddress";

export interface DateFormat {
    readonly relative: boolean;
    readonly shortTime: boolean;
    readonly longTime: boolean;
    readonly shortDate: boolean;
    readonly longDate: boolean;
    readonly dayOfWeek: boolean;
}

export interface TextRange {
    readonly offset: number;
    readonly length: number;
}

export type TextEntity =
    | (TextRange & { readonly type: PlainEntityType })
    | (TextRange & { readonly type: "pre"; readonly language: string })
    | (TextRange & { readonly type: "textUrl"; readonly url: string })
    | (TextRange & { readonly type: "mentionName"; readonly userId: bigint })
    | (TextRange & { readonly type: "customEmoji"; readonly documentId: bigint })
    | (TextRange & { readonly type: "blockquote"; readonly collapsed: boolean })
    | (TextRange & { readonly type: "formattedDate"; readonly date: number; readonly format: DateFormat })
    | (TextRange & { readonly type: "mediaTimestamp"; readonly timestamp: number });

export type EntityType = TextEntity["type"];

export interface FormattedText {
    readonly text: string;
    readonly entities: readonly TextEntity[];
}

export interface ParseOptions {
    strict?: boolean;
}

export interface Syntax {
    parse(source: string, options?: ParseOptions): FormattedText;
    render(text: FormattedText): string;
}
