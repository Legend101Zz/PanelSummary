/**
 * What a save's answer may do to the field it came from, when the person may have typed on while the request ran.
 * `fieldStillHoldsSent`: the field has what was sent. `fieldDiffersFromAnswer`: the field now differs from what the server has.
 * The answer is written into the field, and "Saved." said, only when the field still holds what was sent; newer typing is never overwritten.
 * `again`: newer typing that the server does not have yet (the name field saves it next; a handle is never sent twice by itself).
 */
export function afterSave(fieldStillHoldsSent: boolean, fieldDiffersFromAnswer: boolean): { adopt: boolean; saved: boolean; again: boolean } {
  return { adopt: fieldStillHoldsSent, saved: fieldStillHoldsSent, again: !fieldStillHoldsSent && fieldDiffersFromAnswer };
}
