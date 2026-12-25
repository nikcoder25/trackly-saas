/**
 * Which of the owner's brands a team member can open.
 *
 * team_members.brand_ids is a JSON array of brand ids. NULL means every
 * brand of the owner, now and later, which is what every row meant before the
 * column existed. An empty list means none.
 *
 * Every query that lets a team member reach a brand must include this
 * condition next to its owner_id / member_id match.
 *
 * The column is read through to_jsonb so a process that has not run the
 * migration yet reads NULL instead of failing: no limited row can exist
 * before the column does.
 */
export function teamBrandSql(tm = 'tm', brandId = 'b.id'): string {
  const ids = `(to_jsonb(${tm})->'brand_ids')`;
  return `(COALESCE(${ids}, 'null'::jsonb) = 'null'::jsonb OR ${ids} ? ${brandId})`;
}
