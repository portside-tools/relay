import type { GitContext, RelayState, RelayTask } from './types.js';

function shortHash(hash?: string): string {
  return hash ? hash.slice(0, 7) : 'none';
}

function singleLine(value: string): string {
  return value.replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim();
}

function escapeCell(value: string): string {
  return singleLine(value).replace(/\|/g, '\\|');
}

function renderTaskRow(task: RelayTask): string {
  const ref = task.ref ? escapeCell(task.ref) : '';
  const note = task.note ? escapeCell(task.note) : '';
  return `| ${escapeCell(task.id)} | \`${task.status}\` | ${escapeCell(task.title)} | ${ref} | ${note} |`;
}

/**
 * Renders Relay State (and optional live Git Drift) as crisp, human-readable Markdown.
 */
export function renderHandoffMarkdown(state: RelayState | null, git?: GitContext): string {
  const lines: string[] = ['# Relay Handoff'];

  if (!state) {
    lines.push('');
    lines.push(
      'No handoff saved yet. Run `relay save --summary "..."` or call `save_handoff` to initialize `.relay/`.',
    );
    if (git?.isGitRepo) {
      lines.push('');
      lines.push('## Git Context');
      lines.push(
        `- **Branch:** \`${git.currentBranch ?? 'unknown'}\` (\`${shortHash(git.currentHead)}\`)`,
      );
      lines.push(`- **Dirty files:** ${git.dirtyFiles.length}`);
    }
    return lines.join('\n');
  }

  const current = state.current;
  lines.push('');
  const meta: string[] = [`**Updated:** ${state.updatedAt}`];
  if (current?.branch) {
    meta.push(`**Branch:** \`${current.branch}\``);
  }
  if (current?.headCommit) {
    meta.push(`**Commit:** \`${shortHash(current.headCommit)}\``);
  }
  lines.push(meta.join(' · '));

  if (git?.isGitRepo) {
    const hasDrift =
      git.branchChanged ||
      git.diverged ||
      git.commitsSinceHandoff.length > 0 ||
      git.dirtyFiles.length > 0;
    if (hasDrift) {
      lines.push('');
      lines.push('## Git Drift Since Last Handoff');
      if (git.branchChanged) {
        lines.push(
          `- **Branch changed:** \`${current?.branch ?? 'unknown'}\` -> \`${git.currentBranch ?? 'unknown'}\``,
        );
      }
      if (git.diverged) {
        lines.push(
          '- **History diverged:** last handoff commit is not an ancestor of `HEAD` (rebased or force-pushed).',
        );
      }
      if (git.commitsSinceHandoff.length > 0) {
        lines.push(`- **Commits since handoff (${git.commitsSinceHandoff.length}):**`);
        for (const commit of git.commitsSinceHandoff) {
          lines.push(`  - \`${commit.hash}\` ${singleLine(commit.subject)}`);
        }
      }
      if (git.dirtyFiles.length > 0) {
        const preview = git.dirtyFiles.slice(0, 15);
        const remaining = git.dirtyFiles.length - preview.length;
        const suffix = remaining > 0 ? ` (+${remaining} more)` : '';
        lines.push(
          `- **Dirty files (${git.dirtyFiles.length}):** ${preview.map((f) => `\`${f}\``).join(', ')}${suffix}`,
        );
      }
    }
  }

  lines.push('');
  lines.push('## Summary');
  lines.push(current ? current.summary : '_No session summary saved yet._');

  if (current && current.nextSteps.length > 0) {
    lines.push('');
    lines.push('## Next Steps');
    for (const step of current.nextSteps) {
      lines.push(`- [ ] ${singleLine(step)}`);
    }
  }

  if (current && current.blockers.length > 0) {
    lines.push('');
    lines.push('## Blockers');
    for (const blocker of current.blockers) {
      lines.push(`- ${singleLine(blocker)}`);
    }
  }

  if (current && current.decisions.length > 0) {
    lines.push('');
    lines.push('## Decisions');
    for (const decision of current.decisions) {
      lines.push(`- ${singleLine(decision)}`);
    }
  }

  if (state.tasks.length > 0) {
    lines.push('');
    lines.push('## Tasks');
    lines.push('| ID | Status | Title | Ref | Note |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const task of state.tasks) {
      lines.push(renderTaskRow(task));
    }
  }

  if (state.history.length > 0) {
    lines.push('');
    lines.push(`## Recent History (${state.history.length})`);
    for (const entry of state.history) {
      const refBits = [
        entry.branch ? `\`${entry.branch}\`` : null,
        entry.headCommit ? `\`${shortHash(entry.headCommit)}\`` : null,
      ]
        .filter(Boolean)
        .join(' ');
      const prefix = refBits ? `${entry.savedAt} (${refBits})` : entry.savedAt;
      lines.push(
        `- **${prefix}:** ${singleLine(entry.summary)} _(${entry.nextStepsCount} next step(s))_`,
      );
    }
  }

  return lines.join('\n');
}
