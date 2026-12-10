// Buffer status = EYVImportStatus enum (EYVariantOps), shown with these labels.
export const BUFFER_STATUS = {
  NOT_PROCESSED: 'Not processed',
  VALIDATED: 'Validated',
  IMPORTING: 'Importing',
  PROCESSING: 'Processing',
  PROCESSED: 'Processed',
  MUTATION_APPLIED: 'Mutation Applied',
  ERROR: 'Error',
};
export const BUFFER_STATUSES = Object.values(BUFFER_STATUS);

// EYVImportStatus enum value (as OData returns it) -> label
export const IMPORT_STATUS_LABELS = {
  NotProcessed: BUFFER_STATUS.NOT_PROCESSED,
  Validated: BUFFER_STATUS.VALIDATED,
  Importing: BUFFER_STATUS.IMPORTING,
  Processing: BUFFER_STATUS.PROCESSING,
  Processed: BUFFER_STATUS.PROCESSED,
  Mutated: BUFFER_STATUS.MUTATION_APPLIED,
  Error: BUFFER_STATUS.ERROR,
};

// Still being handled by D365 – the upload list refreshes on its own while any row is in one of these.
export const BUFFER_WAITING = [BUFFER_STATUS.NOT_PROCESSED, BUFFER_STATUS.VALIDATED, BUFFER_STATUS.IMPORTING, BUFFER_STATUS.PROCESSING];

export const ORDER_STATUS = {
  OPEN: 'Open order',
  DELIVERED: 'Delivered',
  INVOICED: 'Invoiced',
  CANCELLED: 'Cancelled',
};

export const LINE_GROUP_STATUS = {
  APPROVED: 'Approved',
  PENDING: 'Pending',
  CANCELLED: 'Cancelled',
};

// Sales order list views. The list loads one view at a time, filtered in D365.
export const ORDER_VIEWS = ['open', 'all', 'invoiced'];
