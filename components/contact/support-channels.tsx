import { ChatIcon } from "@/components/icons";
import type { SupportChannel } from "@/lib/contact/support";

/** The owner's public support channels (lib/contact/support.ts); nothing when none are set. */
export function SupportChannels({ channels, className = "" }: { channels: SupportChannel[]; className?: string }) {
  if (channels.length === 0) return null;
  return (
    <ul className={`flex flex-wrap gap-2 ${className}`}>
      {channels.map((c) => (
        <li key={c.kind}>
          <a
            href={c.href}
            {...(c.kind === "whatsapp" ? { target: "_blank", rel: "noopener noreferrer" } : {})}
            className="btn btn-forest h-11"
          >
            <ChatIcon width={18} height={18} aria-hidden="true" />
            {c.label}
            <span className="font-normal opacity-85">({c.display})</span>
          </a>
        </li>
      ))}
    </ul>
  );
}
