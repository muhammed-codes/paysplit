'use client';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { AuthModal, PrimaryButton, SecondaryButton } from '@/components/auth/modal';
import { RayBadge } from '@/components/ray-badge';
import { useMeQuery } from '@/lib/session';

function Step({ n, title, note }: { n: number; title: string; note: string }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col items-start gap-[8px] rounded-[20px] border border-[#e4e4e4] bg-white p-[16px]">
      <div className="flex w-full flex-col items-start gap-[12px] px-[8px]">
        <span className="flex items-center gap-[10px] rounded-[50px] bg-[#f0f1f5] px-[12px] py-[4px]">
          <Image src="/figma/star.svg" alt="" width={14} height={13} />
          <span className="text-[12px] leading-[24px] tracking-[0.3px] text-[#9a9ba0]">Step {n}</span>
        </span>
        <div className="flex w-full flex-col items-start gap-[8px] text-left">
          <span className="text-[18px] font-semibold leading-[20px] tracking-[0.3px] text-[#121212]">{title}</span>
          <span className="text-[14px] leading-[24px] text-[#4f4e55]">{note}</span>
        </div>
      </div>
    </div>
  );
}

/** Figma "Modal" 6026:26835 — Welcome to PaySplit. */
export default function Page() {
  const router = useRouter();
  const { data: me } = useMeQuery();
  return (
    <AuthModal
      width={803}
      title={`Welcome to PaySplit${me ? `, ${me.firstName}` : ''}`}
      sub={<span className="mx-auto block max-w-[511px]">Your account and security credentials are confirmed. Let&apos;s personalise your profile and set up your salary partitions in under 3 minutes.</span>}
      header={
        <div className="flex h-[269px] w-full flex-col items-center p-[24px]">
          <div className="relative w-full flex-1 overflow-hidden">
            <RayBadge dy={23.1} />
          </div>
        </div>
      }
    >
      <div className="flex w-full items-start gap-[16px]">
        <Step n={1} title="Profile & Identity Verification" note="Biometric liveness" />
        <Step n={2} title="Setup Checklist" note="Income, vaults & rules" />
      </div>
      <div className="flex w-full flex-col pt-[20px]">
        {/* eslint-disable-next-line @next/next/no-img-element -- divider asset from the board */}
        <img src="/figma/divider-wide.svg" alt="" className="-mx-[24px] block h-[25px] w-[calc(100%+48px)] max-w-none" />
        <div className="flex w-full items-start gap-[12px] pb-[24px]">
          <SecondaryButton onClick={() => router.push('/dashboard')}>Go to Dashboard</SecondaryButton>
          <PrimaryButton type="button" onClick={() => router.push('/onboarding')}>
            Continue to KYC
          </PrimaryButton>
        </div>
      </div>
    </AuthModal>
  );
}
