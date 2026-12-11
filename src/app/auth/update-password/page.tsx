import { UpdatePasswordForm } from "./UpdatePasswordForm";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function first(value: string | string[] | undefined): string | null {
  const v = Array.isArray(value) ? value[0] : value;
  return v ? v : null;
}

export default async function UpdatePasswordPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const reason = first(params.reason) === "confirm" ? "confirm" : null;
  return <UpdatePasswordForm reason={reason} next={first(params.next)} />;
}
