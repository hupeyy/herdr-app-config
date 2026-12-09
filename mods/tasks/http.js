// A failed API call as one short line. A gateway error (502/503/504) answers with an HTML page,
// so an HTML body gives its <title> ("502 Bad Gateway") instead of the raw markup.
export function httpError(status, text = "", reason = "") {
  const title = /<title>([^<]*)<\/title>/i.exec(text)?.[1]?.replace(/^\d+\s*/, "");
  const body = reason || title || text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);
  const retry = status >= 500 ? " (the service is down for a moment; the next refresh tries again)" : "";
  return new Error(`HTTP ${status}${body ? ` ${body}` : ""}${retry}`);
}
