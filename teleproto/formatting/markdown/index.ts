import type { NormalizeOptions } from "../normalize/normalize";
import type { Syntax } from "../model";
import { normalize } from "../normalize/normalize";
import { parseMarkdown } from "./parseMarkdown";
import { getMarkdown, renderMarkdown } from "./renderMarkdown";

export { parseMarkdown, getMarkdown, renderMarkdown };

const KEEP_AS_IS: NormalizeOptions = { allowEmpty: true, allowEmptyString: true, trim: false };

export const markdown: Syntax = {
    parse: (source, options) => normalize(parseMarkdown(normalize({ text: source, entities: [] }, KEEP_AS_IS), options)),
    render: renderMarkdown,
};
