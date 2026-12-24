import type { TextEntity } from "../../formatting/model";

export function linkFoundUrls(text: string, entities: readonly TextEntity[]): TextEntity[] {
    return entities.map((entity): TextEntity => {
        if (entity.type !== "url" && entity.type !== "email") return entity;
        const { offset, length } = entity;
        const found = text.slice(offset, offset + length);
        return { type: "textUrl", offset, length, url: entity.type === "email" ? `mailto:${found}` : found };
    });
}
