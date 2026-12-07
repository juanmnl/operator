import type { Project } from '../../../shared/types'
import { TeamView } from './TeamView'
import { PageShell } from '../settings/PageShell'

// The Agents page. It had two tabs: Fleet (every running lane across projects, plus lanes with
// queued tasks) and Team. Fleet repeated the rail and the gallery and was removed on 2026-12-07;
// Team (lib/team: the app's one definition of each role, which every project's lanes read) is
// now the whole page.

export function AgentsHubView({ projects }: { projects: Project[] }) {
  return (
    <PageShell
      title="Agents"
      subtitle="One team for the whole app. Each role is defined here once; a project only records what it does differently."
      measure="grid"
    >
      <TeamView projects={projects} />
    </PageShell>
  )
}
