'use client';

import { useConsentManager } from '@c15t/nextjs/client';

interface Props {
  label: string;
  className?: string;
}

// Lets shoppers reopen the consent preferences dialog at any time, so consent
// can be changed or withdrawn as easily as it was given.
export function CookiePreferencesButton({ label, className }: Props) {
  const { setIsPrivacyDialogOpen } = useConsentManager();

  return (
    <button className={className} onClick={() => setIsPrivacyDialogOpen(true)} type="button">
      {label}
    </button>
  );
}
