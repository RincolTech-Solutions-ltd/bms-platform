import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useLoanRequestsApi } from '../../../api/lending-context';
import type { LoanRequestSummary } from '../../../api/loan-requests';
import { useShellBrand } from '../../../app/branding';
import { BusyButton } from '../../../app/ui/BusyButton';
import { Folded } from '../../../app/ui/Folded';
import { useStaff } from '../context';
import { Problem } from '../retail/ui';
import { mayShareAskLink } from './permissions';
import { shareAskLink } from './loan-request-state';

// The link a lender shares so that customers can ask for a loan (issue #1823, FR-ORG-10): off until the owner switches it on, here, where
// the requests come in. Once it is on it takes one row on top of the list, and opens to the link, Copy, WhatsApp and Switch off.

export const SUMMARY_KEY = ['lending', 'loan-requests', 'summary'] as const;

export function useRequestSummary(wanted: boolean) {
  const api = useLoanRequestsApi();
  return useQuery({ queryKey: SUMMARY_KEY, queryFn: () => api.summary(), enabled: wanted });
}

export function AskLink({ summary, alone }: { summary: LoanRequestSummary; /** Nothing else on the page yet: the link stands open. */ alone: boolean }) {
  const { me } = useStaff();
  const api = useLoanRequestsApi();
  const queryClient = useQueryClient();
  const may = mayShareAskLink(me);
  // Switched on just now: the link is what the person came for, so it is not folded away.
  const [justOn, setJustOn] = useState(false);
  const change = useMutation({
    mutationFn: (open: boolean) => api.setOpen(open),
    onSuccess: (now, open) => {
      queryClient.setQueryData(SUMMARY_KEY, now);
      setJustOn(open);
    },
    meta: { success: (now: LoanRequestSummary) => (now.open ? 'The link is on' : 'The link is off'), what: 'The change to the link' },
  });
  if (!summary.open) {
    return (
      <section className="rt-card stack" aria-labelledby="ask-link-title" data-tour="loan-request-link">
        <h2 id="ask-link-title">Let customers ask for a loan online</h2>
        <p>{may ? 'Send one link on WhatsApp or print it. What customers send comes here, and you call them.' : 'The link is off. The owner can switch it on here.'}</p>
        <Problem error={change.error} />
        {may && <BusyButton type="button" className="btn-primary btn-block" busy={change.isPending} onClick={() => change.mutate(true)}>Switch on</BusyButton>}
      </section>
    );
  }
  const folded = !alone && !justOn;
  return (
    <div data-tour="loan-request-link">
      <Folded on={folded} label="Your link is on">
        <section className="rt-card stack" aria-label="Your link">
          {!folded && <h2>Your link is on</h2>}
          <LinkToShare link={summary.link ?? ''} />
          <Problem error={change.error} />
          {may && <BusyButton type="button" className="btn-ghost" busy={change.isPending} onClick={() => change.mutate(false)}>Switch off</BusyButton>}
        </section>
      </Folded>
    </div>
  );
}

function LinkToShare({ link }: { link: string }) {
  const business = useShellBrand().name || 'us';
  const field = useRef<HTMLInputElement>(null);
  const [said, setSaid] = useState<string | null>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setSaid('Copied. Paste it into a message or on a poster.');
      return;
    } catch {
      // No clipboard permission: the link is selected, so the person can copy it by hand.
    }
    field.current?.focus();
    field.current?.select();
    setSaid('Your phone would not copy it. The link is selected: press and hold, then choose Copy.');
  }

  return (
    <>
      <label htmlFor="ask-link">Link for customers</label>
      <input id="ask-link" ref={field} readOnly value={link} spellCheck={false} onFocus={(e) => e.currentTarget.select()} />
      <div className="ln-two">
        <button type="button" className="btn-primary" onClick={() => void copy()}>Copy</button>
        <a className="btn" href={shareAskLink(business, link)} target="_blank" rel="noopener noreferrer" aria-label="Share on WhatsApp">WhatsApp</a>
      </div>
      {said && <p role="status">{said}</p>}
    </>
  );
}
