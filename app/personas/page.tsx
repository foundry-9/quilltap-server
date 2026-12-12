import { redirect } from 'next/navigation';

/**
 * The old personas address. Personas are now characters the user plays, and
 * the Characters page has no filter for them, so the redirect carries no
 * parameter (#617).
 */
export default function Page() {
  redirect('/aurora');
}
