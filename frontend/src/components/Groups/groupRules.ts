import { GROUP_DESCRIPTION_MAX, GROUP_NAME_MAX, type GroupFields } from '../../api/groups';
import type { FieldMap } from '../../utils/explainError';
import { atMost } from '../../utils/rules';

export type GroupFieldName = 'name' | 'description';

/** What's wrong with a group's name and description (GroupIn in backend/app/schemas.py). */
export const groupMistakes = (fields: GroupFields): Record<GroupFieldName, string> => ({
  name: fields.name.trim() ? atMost(fields.name, GROUP_NAME_MAX) : 'Give the group a name.',
  description: atMost(fields.description, GROUP_DESCRIPTION_MAX),
});

export const GROUP_FIELDS: FieldMap<GroupFieldName> = {
  name: { field: 'name', text: `Use 1 to ${GROUP_NAME_MAX} characters that can be seen.` },
  description: { field: 'description', text: `Use at most ${GROUP_DESCRIPTION_MAX} characters.` },
};
