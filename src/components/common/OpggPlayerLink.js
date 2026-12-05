import React from 'react';
import {Typography} from 'antd';

export default function OpggPlayerLink({name}) {
  const riotId = name.match(/^([^#]+)#([^#]+)$/);
  if (!riotId) return name;

  const [, gameName, tagLine] = riotId;
  const url = `https://op.gg/lol/summoners/tw/${encodeURIComponent(gameName)}-${encodeURIComponent(tagLine)}`;

  const openProfile = event => {
    if (!window.require) return;
    event.preventDefault();
    window.require('electron').ipcRenderer.send('open-link', url);
  };

  return <Typography.Link href={url} target="_blank" rel="noopener noreferrer" onClick={openProfile}>{name}</Typography.Link>;
}
