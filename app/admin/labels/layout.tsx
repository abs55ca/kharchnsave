import { LabelSelectionProvider } from "@/components/admin/label-batch";

/** Holds the Print labels page's selection, so changing its filters keeps what's ticked. */
export default function LabelsLayout({ children }: LayoutProps<"/admin/labels">) {
  return <LabelSelectionProvider>{children}</LabelSelectionProvider>;
}
