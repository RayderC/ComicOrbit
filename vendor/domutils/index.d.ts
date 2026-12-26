// cheerio 1.2 pins domutils 3, which has known denial-of-service bugs. domutils 4 fixes them but no longer
// passes these helpers along. Delete this folder and its override once cheerio itself moves to domutils 4.
export * from "domutils-patched";
export { isTag, isCDATA, isText, isComment, isDocument, hasChildren } from "domhandler";
