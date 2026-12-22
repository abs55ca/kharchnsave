import { ChatIcon } from "@/components/icons";
import { pairOrderDraft, pairQuestionDraft, whatsappLink, type PairDraft } from "@/lib/whatsapp/links";

/**
 * "Ask about this pair" and "Order on WhatsApp" on a product page. The
 * message names the pair (name, EU size, condition, SKU) and its public page;
 * nothing about the shopper. A sold-out pair can only be asked about.
 */
export function PairWhatsApp({ digits, pair, soldOut }: { digits: string | null; pair: PairDraft; soldOut: boolean }) {
  const ask = whatsappLink(digits, pairQuestionDraft(pair));
  const order = soldOut ? null : whatsappLink(digits, pairOrderDraft(pair));
  if (!ask) return null;
  return (
    <div className="mt-4 flex flex-wrap gap-2" data-testid="pair-whatsapp">
      <a href={ask} target="_blank" rel="noopener noreferrer" className="btn btn-outline h-10 text-sm">
        <ChatIcon width={16} height={16} aria-hidden="true" />
        Ask about this pair
      </a>
      {order ? (
        <a href={order} target="_blank" rel="noopener noreferrer" className="btn btn-outline h-10 text-sm">
          <ChatIcon width={16} height={16} aria-hidden="true" />
          Order on WhatsApp
        </a>
      ) : null}
    </div>
  );
}
