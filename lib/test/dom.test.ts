import { JSDOM } from "jsdom";
import { el, statusRegion } from "../dom";

const doc = new JSDOM("").window.document;

describe("el", () => {
  it("makes an element with the class name and text as given", () => {
    const e = el(doc, "button", "x-search btn", "Search");
    expect(e.tagName).toBe("BUTTON");
    expect(e.outerHTML).toBe('<button class="x-search btn">Search</button>');
  });

  it("sets no class attribute and no text when they are empty", () => {
    expect(el(doc, "td").outerHTML).toBe("<td></td>");
    expect(el(doc, "td", "", "a").outerHTML).toBe("<td>a</td>");
  });
});

describe("statusRegion", () => {
  it("makes a polite live span with the class name as given", () => {
    expect(statusRegion(doc, "x-status").outerHTML).toBe('<span class="x-status" role="status" aria-live="polite"></span>');
  });
});
