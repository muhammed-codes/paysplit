'use client';
import { setPasswordSchema } from '@paysplit/contracts';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { AuthField } from '@/components/auth/field';
import { AuthModal, PrimaryButton } from '@/components/auth/modal';
import { api } from '@/lib/api';
import { useForm } from '@/lib/use-form';

/**
 * NOT ON THE BOARD (owner chose option A, 2026-12-09): the sign-up frames take no password, so it is
 * set here, right after the email code. Built only from the board's modal, input and button.
 */
export default function Page() {
  const router = useRouter();
  const f = useForm(setPasswordSchema);
  const [v, setV] = useState({ password: '', confirmPassword: '' });
  return (
    <AuthModal
      title="Create your password"
      sub="Use at least 8 characters, with a letter and a number"
      error={f.error}
      onSubmit={async (e) => {
        e.preventDefault();
        const ok = await f.submit(v, (d) => api('/auth/set-password', { method: 'POST', body: d }));
        if (ok !== undefined) router.replace('/auth/welcome');
      }}
      actions={<PrimaryButton busy={f.busy}>Confirm</PrimaryButton>}
    >
      <div className="flex w-full flex-col items-start gap-[16px]">
        <AuthField label="Password" password placeholder="******" autoComplete="new-password" maxLength={128} value={v.password} onChange={(e) => (setV({ ...v, password: e.target.value }), f.clearField('password'))} error={f.fieldErrors.password} />
        <AuthField label="Confirm password" password placeholder="******" autoComplete="new-password" maxLength={128} value={v.confirmPassword} onChange={(e) => (setV({ ...v, confirmPassword: e.target.value }), f.clearField('confirmPassword'))} error={f.fieldErrors.confirmPassword} />
      </div>
    </AuthModal>
  );
}
