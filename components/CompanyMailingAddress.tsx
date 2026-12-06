import { COMPANY_NAME, COMPANY_POSTAL_ADDRESS } from '@/lib/company-address';

/** Public mailing address for legal, contact, and SMS pages. */
export function CompanyMailingAddress({ className }: { className?: string }) {
  return (
    <address className={className || 'not-italic'}>
      {COMPANY_NAME}
      <br />
      {COMPANY_POSTAL_ADDRESS}
    </address>
  );
}
