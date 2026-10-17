import { JSDOM } from "jsdom";
import { fixtureHtml, loadFixture } from "./helpers";
import { enhanceOpenModals } from "../src/main";

function page(...fixtures: { name: string; open: boolean }[]): Document {
  const html = fixtures
    .map((f) => `<div class="modal${f.open ? " in" : ""}"><div class="modal-dialog large">${fixtureHtml(f.name)}</div></div>`)
    .join("");
  return new JSDOM(`<body>${html}</body>`).window.document;
}

/** The inner HTML of a fixture's `.modal-body`, to put into another body. */
const bodyHtml = (name: string): string => loadFixture(name).innerHTML;

const deps = { version: "1.0.0", search: async () => [], open: () => {} };

describe("enhanceOpenModals", () => {
  it("enhances only open modals, once", () => {
    const doc = page({ name: "single-cd", open: true }, { name: "cd-bluray", open: false });
    expect(enhanceOpenModals(doc, deps)).toBe(1);
    expect(doc.querySelectorAll(".minc-isrc-mb-ui").length).toBe(1);
    expect(enhanceOpenModals(doc, deps)).toBe(0);
    doc.querySelectorAll(".modal")[1].classList.add("in");
    expect(enhanceOpenModals(doc, deps)).toBe(1);
  });

  it("ignores open modals without a track table", () => {
    const doc = page({ name: "single-cd", open: true });
    doc.querySelector(".table_wrapper")!.remove();
    expect(enhanceOpenModals(doc, deps)).toBe(0);
  });

  it("enhances again when MINC replaces the contents of the same body", () => {
    const doc = page({ name: "single-cd", open: true });
    const body = doc.querySelector(".modal-body")!;
    expect(enhanceOpenModals(doc, deps)).toBe(1);
    expect(body.classList.contains("minc-isrc-mb")).toBe(true);

    body.innerHTML = bodyHtml("cd-bluray");
    expect(doc.querySelector(".modal-body")).toBe(body);
    expect(enhanceOpenModals(doc, deps)).toBe(1);
    expect(body.querySelectorAll(".minc-isrc-mb-ui").length).toBe(1);
    expect(enhanceOpenModals(doc, deps)).toBe(0);

    body.innerHTML = bodyHtml("cd-bluray");
    expect(enhanceOpenModals(doc, deps)).toBe(1);
    expect(body.querySelectorAll(".minc-isrc-mb-ui").length).toBe(1);
  });

  it("enhances a body that becomes complete after a failed first attempt", () => {
    const doc = page({ name: "single-cd", open: true });
    const body = doc.querySelector(".modal-body")!;
    doc.querySelectorAll(".table_wrapper").forEach((w) => w.classList.remove("table_wrapper"));
    expect(enhanceOpenModals(doc, deps)).toBe(0);
    expect(body.classList.contains("minc-isrc-mb")).toBe(false);

    body.innerHTML = bodyHtml("single-cd");
    expect(enhanceOpenModals(doc, deps)).toBe(1);
    expect(body.querySelectorAll(".minc-isrc-mb-ui").length).toBe(1);
  });
});
