import { badRequest, HttpError } from './errors.js';

/** Deleting only hides a record: it leaves the lists, keeps its history and can be brought back. */
export const deletedFields = {
  deletedAt: { type: Date },
  deletedBy: { type: String, trim: true },
};

export const DELETED = { deletedAt: { $ne: null } };
/** Also matches records saved before deleting existed. */
export const NOT_DELETED = { deletedAt: null };

/** Stops new work on a deleted record. */
export function assertNotDeleted(record) {
  if (record?.deletedAt) throw badRequest(`${record.name} was deleted. Bring it back first.`);
}

export async function refuseDeleted(Model, filter) {
  assertNotDeleted(await Model.findOne(filter).select('name deletedAt').lean());
}

/** Puts a deleted record back in the lists exactly as it was. Does nothing to any other record. */
export function bringBack(Model, id, session = null) {
  return Model.updateOne(
    { _id: id, ...DELETED },
    { $unset: { deletedAt: 1, deletedBy: 1 } },
    { session, timestamps: false }
  );
}

/** Names are unique, so the one in the way can be a deleted record that nobody sees. */
export async function explainDuplicate(error, Model, filter) {
  if (error?.code !== 11000 || !(await Model.exists({ ...filter, ...DELETED }))) return error;
  const kind = Model.modelName.toLowerCase();
  return new HttpError(
    409,
    `You deleted ${kind === 'item' ? 'an' : 'a'} ${kind} with this name. Bring it back from Deleted.`
  );
}
