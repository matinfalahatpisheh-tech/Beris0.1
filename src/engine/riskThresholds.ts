/**
 * From this amount a document counts as high value everywhere it is shown or confirmed: the approval
 * inbox, the pause before confirming many drafts, the work centre, and the separation-of-duties rule
 * for invoices. 5 million toman.
 */
export const HIGH_VALUE_DOCUMENT_RIAL = 50_000_000;

export function isHighValueDocument(amountRial: number): boolean {
  return amountRial >= HIGH_VALUE_DOCUMENT_RIAL;
}
