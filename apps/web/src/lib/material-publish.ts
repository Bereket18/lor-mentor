/**
 * The teacher's material publish control.
 *
 * A material is published unless the teacher unchecks the switch, matching the
 * API service default (`dto.isPublished ?? true`) and the database default
 * (`Material.isPublished boolean not null default true`). Kept as a pure module
 * so the default and the labels can be locked by a unit test without a browser.
 */
export const MATERIAL_PUBLISHED_BY_DEFAULT = true;

export interface MaterialPublishFields {
  isPublished: boolean;
}

/** The publish fields an upload/create request carries. */
export function materialPublishFields(
  isPublished: boolean,
): MaterialPublishFields {
  return { isPublished };
}

/** The badge on a material row. */
export function materialPublishLabel(
  isPublished: boolean,
): "Draft" | "Published" {
  return isPublished ? "Published" : "Draft";
}

/** The value to send when the teacher toggles a row. */
export function nextPublishState(isPublished: boolean): boolean {
  return !isPublished;
}
