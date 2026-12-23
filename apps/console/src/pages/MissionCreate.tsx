import { PageHead } from "../components/PageHead";
import { Shell } from "../components/Shell";
import { usePageTitle } from "../lib/hooks";
import { MissionForm } from "./MissionForm";

export function MissionCreate() {
  usePageTitle("New mission");
  return (
    <Shell>
      <PageHead
        eyebrow="Draft"
        title="New mission"
        lede="Scope a lab target, set the impact cap, and keep red/validator profiles distinct."
      />
      <MissionForm />
    </Shell>
  );
}
