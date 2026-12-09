import { useEffect, useRef } from "react";

type SupportDestination = "help" | "faq" | "my-quests" | "requests";

const rewardPolicy = "Participants arrange and send the agreed reward directly, using cash or an external payment service. Busy Beaver records what each participant reports. It does not process, hold, verify, guarantee, or reverse payments.";
const receiptInstructions = "After approving completion, the requester sends the agreed reward directly and selects “I sent the reward.” The helper selects “Confirm receipt” only after checking that the reward arrived.";
const disputeInstructions = "Open the quest from Activity and choose “Report problem” while the quest is active. Describe what happened and include relevant text notes. Keep passwords, bank details, and other sensitive information out of the report.";

const steps = [
  { title: "Post a quest", text: "Choose “Post a quest” and describe the work, the location or pickup and drop-off, the timing, and the reward. Check Activity for its status. A listing may need moderation approval before it appears in Explore." },
  { title: "Accept and track the work", text: "Browse quests in Explore or switch to Map view and review the task, reward, locations, and deadline before accepting. Busy Beaver saves the agreed terms at acceptance. Open the quest from Activity to message the other participant and update progress as you work." },
  { title: "Confirm completion", text: "For delivery quests, the helper confirms pickup to unlock the drop-off location, then confirms delivery. The requester reviews and approves completion. For other tasks, the requester uses “Mark as complete” to submit completion notes. If there is a problem, use “Report problem” from the quest." },
  { title: "Send and confirm the reward", text: receiptInstructions },
];

const questions = [
  { title: "Where do I find a quest I posted or accepted?", text: "Open Activity to see quests you posted or accepted. Open a quest to see its current status, agreement, and available actions." },
  { title: "Can I cancel a quest?", text: "Use “Cancel quest” and enter a reason when the action is available. If a deliverer cancels before pickup, the listing can reopen before its deadline. After pickup, use “Report problem” from the quest and coordinate the item’s return or another resolution with the requester." },
  { title: "What if I confirmed pickup or delivery by mistake?", text: "Use “Report incorrect status” when available and explain what happened. The requester can approve or decline your correction. A delivery confirmation can be corrected before the requester approves completion." },
  { title: "What happens when a listing expires?", text: "An unaccepted listing stops appearing in Explore after its deadline. If it is eligible for an extension, the requester can choose “Extend deadline” from the quest during the 24-hour grace period." },
  { title: "Does Busy Beaver handle payments or refunds?", text: rewardPolicy },
  { title: "What if the reward hasn’t arrived?", text: "Check your external payment account or agreed payment method and message the requester to check the details. Confirm receipt only once the reward arrives. If the issue remains, use “Report problem” on the quest. Contact the external payment service for help with a transfer it handled." },
  { title: "How do I report a problem with a quest?", text: disputeInstructions },
  { title: "When can I leave a review?", text: "Once the helper confirms receipt and the quest is completed, each participant can leave one review from the quest page." },
];

export default function SupportPage({ page, onNavigate, onFeedback }: {
  page: "help" | "faq";
  onNavigate: (page: SupportDestination) => void;
  onFeedback?: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const isHelp = page === "help";

  useEffect(() => {
    heading.current?.focus();
  }, [page]);

  return (
    <main aria-labelledby="support-title" className="mx-auto grid max-w-4xl gap-6 px-4 py-8 text-[#102A3A] sm:px-6 sm:py-12">
      {!onFeedback && <a className="w-fit text-sm font-bold text-[#08679e] underline underline-offset-4" href="/">Back to Busy Beaver</a>}
      <header className="grid gap-4 rounded-2xl border border-[#BED8D4] bg-[#EAF3F2] p-5 sm:p-8">
        <nav aria-label="Support pages" className="flex gap-2">
          {(["help", "faq"] as const).map(destination => (
            <button key={destination} type="button" onClick={() => onNavigate(destination)} disabled={page === destination}
              aria-current={page === destination ? "page" : undefined}
              className="rounded-lg px-4 py-2 text-sm font-bold text-[#08679e] hover:bg-white aria-[current=page]:bg-[#08679e] aria-[current=page]:text-white">
              {destination === "help" ? "Help" : "FAQ"}
            </button>
          ))}
        </nav>
        <h1 id="support-title" ref={heading} tabIndex={-1} className="product-page-title support-heading">{isHelp ? "Help" : "Frequently asked questions"}</h1>
        <p className="text-slate-700">{isHelp ? "Follow a quest from posting through reward confirmation, and find out where to get help if something goes wrong." : "Answers about quest status, cancellations, rewards, and reviews."}</p>
      </header>

      {isHelp ? <>
        <section aria-labelledby="quest-guide" className="rounded-2xl border border-[#BED8D4] bg-white p-5 sm:p-8">
          <h2 id="quest-guide" className="text-xl font-extrabold">How a quest works</h2>
          <ol className="mt-4 list-decimal space-y-4 pl-6 marker:font-bold marker:text-[#08679e]">
            {steps.map(step => <li key={step.title} className="pl-1">
              <h3 className="font-bold">{step.title}</h3>
              <p className="mt-1 leading-relaxed text-slate-700">{step.text}</p>
            </li>)}
          </ol>
          {onFeedback && <div className="mt-5 flex flex-wrap gap-4 text-sm font-bold text-[#08679e]">
            <button type="button" className="underline underline-offset-4" onClick={() => onNavigate("requests")}>Browse quests</button>
          </div>}
        </section>
        <section aria-labelledby="reward-boundaries" className="rounded-2xl border border-[#BED8D4] bg-white p-5 sm:p-8">
          <h2 id="reward-boundaries" className="text-xl font-extrabold">Rewards and payment</h2>
          <p className="mt-2 leading-relaxed text-slate-700">{rewardPolicy} Keep passwords and card or bank details out of payment instructions and messages.</p>
        </section>
      </> : (
        <div className="grid gap-3">
          {questions.map(question => <details key={question.title} className="rounded-xl border border-[#BED8D4] bg-white">
            <summary className="cursor-pointer rounded-xl px-5 py-4 font-bold marker:text-[#08679e] hover:bg-[#EAF3F2]">{question.title}</summary>
            <p className="px-5 pb-4 leading-relaxed text-slate-700">{question.text}</p>
          </details>)}
        </div>
      )}

      <section aria-labelledby="get-help" className="rounded-2xl border border-[#BED8D4] bg-white p-5 sm:p-8">
        <h2 id="get-help" className="text-xl font-extrabold">Get help with a problem</h2>
        {isHelp && <p className="mt-2 leading-relaxed text-slate-700">{disputeInstructions}</p>}
        <p className="mt-2 leading-relaxed text-slate-700">{onFeedback ? "For an app bug or suggestion, use Send feedback." : "Sign in to open Activity or send feedback about the app."}</p>
        {onFeedback && <div className="mt-4 flex flex-wrap items-center gap-4">
          <button type="button" onClick={onFeedback} className="rounded-lg bg-[#08679e] px-4 py-2 text-sm font-bold text-white hover:bg-[#075785]">Send feedback</button>
          <button type="button" onClick={() => onNavigate("my-quests")} className="text-sm font-bold text-[#08679e] underline underline-offset-4">Open My quests</button>
        </div>}
      </section>
    </main>
  );
}
