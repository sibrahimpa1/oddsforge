import { site } from "@/lib/site";

export { default } from "@/components/Shell";
export const metadata = site;
export const dynamic = "force-dynamic"; // each response carries its own script nonce
