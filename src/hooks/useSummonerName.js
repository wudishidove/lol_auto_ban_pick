import {useState, useEffect} from 'react';
import ApiUtils from '../api/api-utils';


function useSummonerName(puuid) {
  const [summoner, setSummoner] = useState(null);

  useEffect(() => {
    if (!puuid) return;

    let cancelled = false;
    ApiUtils.getSummonerByPuuidFromCache(puuid).then(data => {
      if (!cancelled) setSummoner({puuid, data});
    });
    return () => {
      cancelled = true;
    };
  }, [puuid]);

  const data = summoner?.puuid === puuid ? summoner?.data : null;
  if (data?.gameName && data.tagLine) return `${data.gameName}#${data.tagLine}`;
  return data?.gameName || data?.internalName || '';
}

export default useSummonerName;