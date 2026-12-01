/**
 * The parts of a MINC product modal that the script reads, and the script's own panel. The parser, the
 * page observer and the UI all use these, so a change to MINC's markup needs a change here only.
 */

/** Class names of the MINC markup that the parser reads. */
export const CLASS = {
  modal: "modal",
  /** On the modal, it means the modal is open. */
  open: "in",
  modalBody: "modal-body",
  modalTitle: "modal-title",
  /** The product details: catalog number, barcode, disc and track counts. */
  detail: "detail_data",
  /** One disc: its details and its track list. */
  disc: "table_wrapper",
  trackList: "cd-detail2-track-list",
  discData: "disk_data",
} as const;

/** The attribute that names the column of a track cell. */
export const CELL_ATTRIBUTE = "data-th";

export const MODAL = `.${CLASS.modal}`;
export const MODAL_OPEN = `.${CLASS.modal}.${CLASS.open}`;
export const MODAL_BODY = `.${CLASS.modalBody}`;
export const MODAL_TITLE = `.${CLASS.modalTitle}`;
export const DETAIL = `.${CLASS.detail}`;
export const DISC = `.${CLASS.disc}`;
export const TRACK_LIST = `table.${CLASS.trackList}`;
export const DISC_DATA = `.${CLASS.discData}`;

/** A track cell of the given column, such as "ISRC". */
export const cell = (column: string): string => `td[${CELL_ATTRIBUTE}="${column}"]`;

/** The track columns that the parser reads, by their cell attribute value. */
export const TRACK_COLUMN = { order: "曲順", title: "曲名", isrc: "ISRC" } as const;

/** A track cell of any column that the parser reads. Text changes in other cells do not change its data. */
export const PARSED_CELL = Object.values(TRACK_COLUMN).map(cell).join(", ");

/** The parts of a modal that the parser reads: the title, the product details, and the discs. */
export const PARSED = [MODAL_TITLE, DETAIL, DISC].join(", ");

/** The class of the script's panel, which sits inside the product details. */
export const PANEL_CLASS = "minc-isrc-mb-ui";
export const PANEL = `.${PANEL_CLASS}`;
