/** Schema field that identifies one press of a Save button. */
export const clientRequestIdField = { type: String, trim: true, maxlength: 100 };

/** Makes a second save with the same clientRequestId impossible within an organization. */
export function addClientRequestIdIndex(schema) {
  schema.index(
    { organization: 1, clientRequestId: 1 },
    { unique: true, partialFilterExpression: { clientRequestId: { $type: 'string' } } }
  );
}

export function readClientRequestId(req) {
  const value = req.body?.clientRequestId;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/**
 * Creates a record unless this request was already saved, in which case the
 * first record is returned. Covers double taps and retries on a slow network.
 */
export async function createOnce(Model, organization, clientRequestId, create) {
  const findExisting = () => Model.findOne({ organization, clientRequestId });

  if (clientRequestId) {
    const existing = await findExisting();
    if (existing) return { doc: existing, created: false };
  }

  try {
    return { doc: await create(), created: true };
  } catch (error) {
    if (clientRequestId && error?.code === 11000) {
      const existing = await findExisting();
      if (existing) return { doc: existing, created: false };
    }
    throw error;
  }
}
