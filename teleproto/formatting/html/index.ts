import type { Syntax } from "../model";
import { normalize } from "../normalize/normalize";
import { parseHtml } from "./parseHtml";
import { renderHtml } from "./renderHtml";

export { parseHtml, renderHtml };

export const html: Syntax = {
    parse: (source, options) => normalize(parseHtml(source, options)),
    render: renderHtml,
};
