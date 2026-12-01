import { enhance, RECHECK_DELAY_MS, siteOf, watch } from "../src/main";
import type { UiDeps } from "../src/ui";
import { emptyDocument, jwidDocument, mincDocument } from "./helpers";

const deps: UiDeps = {
  version: "1.0.0",
  searchByIswc: async () => [],
  searchByTitle: async () => [],
  lookupWork: async () => {
    throw new Error("unused");
  },
  open: () => null,
};

describe("siteOf", () => {
  it("maps hostnames to sites", () => {
    expect(siteOf("www2.jasrac.or.jp")).toBe("jwid");
    expect(siteOf("www.minc.or.jp")).toBe("minc");
    expect(siteOf("musicbrainz.org")).toBeNull();
  });
});

describe("enhance", () => {
  it("adds one panel to a J-WID page and never a second", () => {
    const doc = jwidDocument("jwid-70342415");
    expect(enhance(doc, "jwid", deps)).toBe("added");
    expect(enhance(doc, "jwid", deps)).toBe("present");
    expect(doc.querySelectorAll(".jasrac-minc-mb").length).toBe(1);
  });

  it("adds one panel to a minc page", () => {
    const doc = mincDocument("minc-25707965-N00913658");
    expect(enhance(doc, "minc", deps)).toBe("added");
    expect(enhance(doc, "minc", deps)).toBe("present");
    expect(doc.querySelectorAll(".jasrac-minc-mb").length).toBe(1);
  });

  it("returns none and warns once when the page has no work", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const doc = emptyDocument("https://www2.jasrac.or.jp/eJwid/main?trxID=F20101");
    expect(enhance(doc, "jwid", deps)).toBe("none");
    expect(enhance(doc, "jwid", deps)).toBe("none");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("jwid");
    warn.mockRestore();
  });
});

describe("watch", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const flush = () => vi.advanceTimersByTimeAsync(0);

  it("adds the panel at once and sets no timer while the panel stays", async () => {
    const doc = jwidDocument("jwid-70342415");
    const observer = watch(doc, "jwid", deps);
    expect(doc.querySelectorAll(".jasrac-minc-mb").length).toBe(1);
    doc.body.appendChild(doc.createElement("div"));
    await flush();
    expect(vi.getTimerCount()).toBe(0);
    observer.disconnect();
  });

  it("adds the panel again after the host replaces the content", async () => {
    const doc = jwidDocument("jwid-70342415");
    const observer = watch(doc, "jwid", deps);
    doc.body.innerHTML = jwidDocument("jwid-70342415").body.innerHTML;
    await flush();
    expect(doc.querySelector(".jasrac-minc-mb")).toBeNull();
    await vi.advanceTimersByTimeAsync(RECHECK_DELAY_MS);
    expect(doc.querySelectorAll(".jasrac-minc-mb").length).toBe(1);
    observer.disconnect();
  });

  it("adds the panel once the work shows up on a page that had none", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const doc = emptyDocument("https://www.minc.or.jp/saku/detail/?jcd=25707965");
    const observer = watch(doc, "minc", deps);
    expect(doc.querySelector(".jasrac-minc-mb")).toBeNull();
    doc.body.innerHTML = mincDocument("minc-25707965-N00913658").body.innerHTML;
    await flush();
    expect(doc.querySelector(".jasrac-minc-mb")).toBeNull();
    await vi.advanceTimersByTimeAsync(RECHECK_DELAY_MS);
    expect(doc.querySelectorAll(".jasrac-minc-mb").length).toBe(1);
    observer.disconnect();
    warn.mockRestore();
  });
});
