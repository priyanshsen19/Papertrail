import Link from "next/link";
import { DeletedNotice } from "@/components/DeletedNotice";
import { Logo, LogoMark } from "@/components/Logo";

export const metadata = {
  title: "Papertrail — answers you can trace back to the page",
};

const PROMISES = [
  {
    title: "Only your documents",
    body: "Answers come from what you uploaded, nothing else. Your files are visible to your account alone, and deleting one removes everything taken from it.",
  },
  {
    title: "Every claim, sourced",
    body: "Each sentence points to the page it came from. Every quote is checked word for word against your document before you see it.",
  },
  {
    title: "Honest when it can't",
    body: "If your documents don't say, Papertrail says so instead of guessing. A wrong answer is worse than no answer.",
  },
];

const STEPS = [
  { n: "01", title: "Upload", body: "PDFs, Markdown or text. Tables stay intact; pages without text are flagged, not hidden." },
  { n: "02", title: "Ask", body: "Plain-language questions. Follow-ups understand what you asked before." },
  { n: "03", title: "Answer", body: "Written only from the passages that match, with a source after every claim." },
  { n: "04", title: "Verify", body: "Quotes that aren't in your document are dropped. No verified source, no answer." },
];

/** A static product preview: an answer, its source and the highlighted quote. */
function AnswerPreview() {
  return (
    <div className="relative">
      <div aria-hidden="true" className="absolute -inset-6 -z-10 rounded-[2rem] bg-accent-soft/60 blur-2xl" />
      <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-[0_20px_60px_-25px_rgb(29_59_51/0.35)] sm:p-6">
        <div className="flex justify-end">
          <p className="max-w-[85%] rounded-2xl rounded-br-sm bg-accent px-4 py-2 text-sm text-white">
            What&apos;s the nightly hotel cap in London?
          </p>
        </div>
        <div className="mt-5 flex gap-3">
          <div aria-hidden="true" className="trail w-2 shrink-0 rounded-full" />
          <div className="min-w-0 flex-1">
            <p className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 ring-1 ring-emerald-200">
              <svg viewBox="0 0 16 16" className="h-3 w-3" aria-hidden="true">
                <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              1 source verified
            </p>
            <p className="mt-2 text-[0.95rem] leading-relaxed text-ink">
              The London hotel cap is $280 per night, including taxes.{" "}
              <span className="rounded bg-accent-soft px-1.5 text-xs font-semibold text-accent">S1</span>
            </p>
            <div className="mt-4 rounded-xl border border-stone-200 bg-stone-50/70 p-3">
              <p className="flex items-center gap-2 text-xs text-stone-500">
                <span className="rounded bg-accent-soft px-1.5 font-semibold text-accent">S1</span>
                <span className="font-medium text-stone-700">Travel &amp; Expense Policy</span> v2 · p. 2 · § Daily allowances
              </p>
              <p className="mt-2 overflow-x-auto whitespace-nowrap font-mono text-[11px] leading-relaxed text-stone-700 sm:text-[12px]">
                | City | Hotel cap per night | Meals |<br />
                <mark className="rounded-sm bg-marker px-0.5 text-ink">| London | $280 | $75 |</mark>
                <br />| New York | $350 | $85 |
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function Home() {
  return (
    <div className="min-h-screen overflow-x-hidden">
      <DeletedNotice />
      <header className="mx-auto flex max-w-6xl items-center justify-between px-5 py-5 sm:px-8">
        <Logo small />
        <nav className="flex items-center gap-2 text-sm font-medium">
          <Link href="/login" className="rounded-lg px-3 py-2 text-stone-700 hover:bg-stone-100">
            Sign in
          </Link>
          <Link href="/signup" className="rounded-lg bg-ink px-4 py-2 text-white hover:bg-accent-deep">
            Get started
          </Link>
        </nav>
      </header>

      <main>
        <section className="mx-auto grid max-w-6xl items-center gap-12 px-5 pb-16 pt-6 sm:pb-20 sm:pt-10 sm:px-8 lg:grid-cols-[1.05fr_1fr] lg:pt-16">
          <div className="rise">
            <p className="inline-flex items-center gap-2 rounded-full border border-stone-200 bg-white px-3 py-1 text-xs font-medium text-stone-600">
              <span className="h-1.5 w-1.5 rounded-full bg-marker-deep" aria-hidden="true" />
              Chat with your documents, without the guesswork
            </p>
            <h1 className="mt-5 font-serif text-[2.6rem] font-semibold leading-[1.05] tracking-tight text-ink sm:text-6xl">
              Answers you can <span className="marker">trace</span> back to the page.
            </h1>
            <p className="mt-5 max-w-xl text-base leading-relaxed sm:mt-6 sm:text-lg text-stone-600">
              Upload your contracts, policies, manuals and reports. Ask in plain language. Papertrail answers only from
              your documents, and shows you exactly where every answer came from.
            </p>
            <div className="mt-8 grid gap-2 sm:flex sm:flex-wrap sm:items-center sm:gap-3">
              <Link
                href="/signup"
                className="rounded-xl bg-accent px-5 py-3 text-center text-sm font-semibold text-white shadow-sm hover:bg-accent-deep"
              >
                Start with your documents →
              </Link>
              <Link href="/login" className="rounded-xl border border-accent/20 px-4 py-3 text-center text-sm font-semibold text-accent hover:bg-accent-soft sm:border-transparent">
                I have an account
              </Link>
            </div>
            <p className="mt-4 text-center text-xs text-stone-500 sm:text-left">Free to try. Your documents are visible only to you.</p>
          </div>
          <div className="rise [animation-delay:120ms]">
            <AnswerPreview />
          </div>
        </section>

        <section className="border-y border-stone-200 bg-white">
          <div className="mx-auto grid max-w-6xl gap-px bg-stone-200 sm:grid-cols-3">
            {PROMISES.map((p) => (
              <div key={p.title} className="bg-white px-5 py-8 sm:px-8 sm:py-10">
                <h2 className="font-serif text-2xl font-semibold text-ink">{p.title}</h2>
                <p className="mt-3 text-sm leading-relaxed text-stone-600">{p.body}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="mx-auto max-w-6xl px-5 py-16 sm:px-8 sm:py-20">
          <h2 className="max-w-2xl font-serif text-3xl font-semibold sm:text-4xl tracking-tight text-ink">
            From question to source, every step leaves a trail.
          </h2>
          <ol className="mt-10 grid gap-7 sm:mt-12 sm:grid-cols-2 sm:gap-8 lg:grid-cols-4">
            {STEPS.map((s, i) => (
              <li key={s.n} className="relative grid grid-cols-[2.5rem_1fr] gap-x-4 sm:block">
                {i < STEPS.length - 1 && (
                  <span
                    aria-hidden="true"
                    className="absolute -bottom-7 left-5 top-12 border-l-2 border-dotted border-accent/40 sm:hidden"
                  />
                )}
                {i < STEPS.length - 1 && (
                  <span
                    aria-hidden="true"
                    className="absolute left-12 right-0 top-5 hidden h-px border-t-2 border-dotted border-accent/40 lg:block"
                  />
                )}
                <span className="relative inline-flex h-10 w-10 items-center justify-center rounded-full bg-accent font-serif text-sm font-semibold text-white">
                  {s.n}
                </span>
                <div>
                  <h3 className="mt-1.5 text-lg font-semibold text-ink sm:mt-4">{s.title}</h3>
                  <p className="mt-1 text-sm leading-relaxed text-stone-600 sm:mt-2">{s.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section className="px-5 pb-20 sm:px-8">
          <div className="paper-lines relative mx-auto max-w-6xl overflow-hidden rounded-3xl bg-accent-deep px-6 py-12 text-center sm:px-8 sm:py-14 sm:px-14">
            <LogoMark className="mx-auto h-12 w-12" inverted />
            <p className="mx-auto mt-6 max-w-2xl font-serif text-2xl leading-snug text-white sm:text-4xl">
              A wrong answer is worse than no answer. So every answer shows its <span className="text-marker">source</span>.
            </p>
            <p className="mt-3 text-sm text-white/70">Built for people who make real decisions from their documents.</p>
            <Link
              href="/signup"
              className="mt-8 inline-block rounded-xl bg-marker px-5 py-3 text-sm font-semibold text-ink hover:bg-marker-deep"
            >
              Create your free account
            </Link>
          </div>
        </section>
      </main>

      <footer className="border-t border-stone-200">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-6 text-xs text-stone-500 sm:px-8">
          <Logo small />
          <p>Answers from your documents, with sources. Nothing else.</p>
        </div>
      </footer>
    </div>
  );
}
