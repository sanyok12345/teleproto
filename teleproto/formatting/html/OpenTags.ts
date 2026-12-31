import type { StartTag } from "./tags";

export interface OpenTag extends StartTag {
    readonly offset: number;
    isClosed: boolean;
}

export class OpenTags {
    private readonly tags: OpenTag[] = [];
    private readonly byName = new Map<string, OpenTag[]>();

    innermost(): OpenTag | undefined {
        while (this.tags.at(-1)?.isClosed) this.tags.pop();
        return this.tags.at(-1);
    }

    add(tag: StartTag, offset: number): void {
        const open = { ...tag, offset, isClosed: false };
        this.tags.push(open);
        const sameName = this.byName.get(tag.name);
        if (sameName) sameName.push(open);
        else this.byName.set(tag.name, [open]);
    }

    close(name: string): OpenTag | undefined {
        const tag = this.byName.get(name || (this.innermost()?.name ?? ""))?.pop();
        if (tag) tag.isClosed = true;
        return tag;
    }
}
