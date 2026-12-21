import { notFound, redirect } from "next/navigation";
import { poolIdForTag } from "@/domain/access";

export const dynamic = "force-dynamic";

// /c/ETHSAFARI26 -> the pool's claim page. Keeps the query string, so QR
// cards like /c/ETHSAFARI26?code=ABCD2345 land with the code filled in.
export default async function ShortLink({ params, searchParams }: {
  params: { tag: string };
  searchParams: Record<string, string | string[] | undefined>;
}) {
  const id = await poolIdForTag(decodeURIComponent(params.tag));
  if (!id) notFound();
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(searchParams)) {
    if (typeof v === "string") qs.set(k, v);
  }
  const q = qs.toString();
  redirect(`/pools/${id}${q ? `?${q}` : ""}`);
}
