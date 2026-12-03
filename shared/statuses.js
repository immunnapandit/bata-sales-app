export const BUFFER_STATUS = {
  INSERTED: 'Inserted',
  PROCESSED: 'Processed',
  MUTATION_APPLIED: 'Mutation Applied',
  ERROR: 'Error',
};
export const BUFFER_STATUSES = Object.values(BUFFER_STATUS);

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
