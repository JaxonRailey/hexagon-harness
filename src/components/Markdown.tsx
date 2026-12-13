import { lazyView } from "./lazyView";

export const Markdown = lazyView(() => import("./MarkdownContent").then(m => m.MarkdownContent));
