export function groupPremades(team) {
  const groups = new Map();
  for (const player of team) {
    // 缺少組隊 ID 的玩家各自獨立，避免誤判成同一組。
    const id = player.teamParticipantId;
    const key = !id || id === '0' ? player : String(id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(player);
  }
  return [...groups.values()].sort((a, b) => b.length - a.length);
}

export function getMatchDuos(gameData, puuid) {
  const {teamOne, teamTwo} = gameData || {};
  if (!puuid || !teamOne?.length || !teamTwo?.length) return null;
  const teams = [teamOne, teamTwo];
  const side = teams.findIndex(team => team.some(player => player.puuid === puuid));
  if (side === -1) return null;
  const duos = team => groupPremades(team).filter(group => group.length === 2);
  const allies = duos(teams[side]);
  const enemies = duos(teams[1 - side]);
  return allies.length || enemies.length ? {allies, enemies} : null;
}
