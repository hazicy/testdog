import { AuthForm } from '@/features/auth/components/AuthForm';
import { configuredProviders } from '@/backend';

export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ callbackURL?: string }>;
}) {
  const params = await searchParams;

  return (
    <AuthForm
      mode="register"
      providers={await configuredProviders()}
      callbackURL={params.callbackURL}
    />
  );
}
