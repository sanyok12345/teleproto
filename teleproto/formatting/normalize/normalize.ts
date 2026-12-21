import { FormattingError } from "../FormattingError";
import type { FormattedText, TextEntity } from "../model";
import { MAX_ENTITY_RANGE, MAX_TEXT_BYTES, entityEnd, sortEntities, withRange } from "../rules";
import { isWellFormed, utf8Length } from "../unicode";
import { findEntities, findMediaTimestampEntities } from "../detect";
import { fixEntities, mergeFoundEntities, removeEmptyEntities } from "./nesting";
import { cleanText, cleanTextWithEntities } from "./sanitize";
import { isEmptyString, lastVisibleIndex, leadingWhitespace, truncateUtf8 } from "./trim";

export interface NormalizeOptions {
    allowEmpty?: boolean;
    allowEmptyString?: boolean;
    trim?: boolean;
    findEntities?: boolean;
    findBotCommands?: boolean;
    findMediaTimestamps?: boolean;
}

function checkRanges(entities: readonly TextEntity[]): void {
    for (const entity of entities) {
        if (entity.offset < 0 || entity.offset > MAX_ENTITY_RANGE) {
            throw new FormattingError(`Receive an entity with incorrect offset ${entity.offset}`);
        }
        if (entity.length < 0 || entity.length > MAX_ENTITY_RANGE) {
            throw new FormattingError(`Receive an entity with incorrect length ${entity.length}`);
        }
    }
}

function trimText(text: string, input: TextEntity[], last: number): FormattedText {
    const end = last + 1;
    const kept = input.filter((entity) => entity.offset <= last);
    let resort = false;
    const entities = kept.map((entity) => {
        if (entityEnd(entity) <= end) return entity;
        resort = true;
        return withRange(entity, entity.offset, end - entity.offset);
    });
    if (resort) sortEntities(entities);
    const trimmed = text.slice(0, end);
    const shift = leadingWhitespace(trimmed, entities.length ? entities[0].offset : trimmed.length);
    if (!shift) return { text: trimmed, entities };
    return {
        text: trimmed.slice(shift),
        entities: entities.map((entity) => withRange(entity, entity.offset - shift, entity.length)),
    };
}

export function normalize(input: FormattedText, options: NormalizeOptions = {}): FormattedText {
    const { allowEmpty = true, allowEmptyString = false, trim = true } = options;
    if (!isWellFormed(input.text)) throw new FormattingError("Strings must be encoded in UTF-8");
    let cleaned: { text: string; entities: TextEntity[] };
    if (input.entities.length) {
        checkRanges(input.entities);
        cleaned = cleanTextWithEntities(input.text, fixEntities(removeEmptyEntities(input.entities)));
    } else {
        cleaned = { text: cleanText(input.text), entities: [] };
    }
    const last = lastVisibleIndex(cleaned.text);
    if (last < 0) {
        if (allowEmpty) return { text: "", entities: [] };
        throw new FormattingError("Text must be non-empty");
    }
    const fixed = fixEntities(removeEmptyEntities(cleaned.entities));
    let { text, entities } = trim ? trimText(cleaned.text, fixed, last) : { text: cleaned.text, entities: fixed };
    if (isEmptyString(text)) {
        if (!allowEmpty) throw new FormattingError("Text must be non-empty");
        if (!allowEmptyString) return { text: "", entities: [] };
    }
    if (utf8Length(text) > MAX_TEXT_BYTES) {
        text = truncateUtf8(text, MAX_TEXT_BYTES);
        const length = text.length;
        entities = entities.filter((entity) => entityEnd(entity) <= length);
    }
    const { findBotCommands = true, findMediaTimestamps = false } = options;
    if (options.findEntities) {
        entities = mergeFoundEntities(entities, findEntities(text, { botCommands: findBotCommands, mediaTimestamps: findMediaTimestamps }));
    } else if (findMediaTimestamps) {
        entities = mergeFoundEntities(entities, findMediaTimestampEntities(text));
    }
    return { text, entities };
}
