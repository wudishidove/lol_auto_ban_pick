import React, {useEffect, useState} from 'react';
import {Button, Card, Empty, Input, Popconfirm, Space, Tag, Tooltip, Typography} from 'antd';
import {ArrowRightOutlined, DeleteOutlined, EditOutlined} from '@ant-design/icons';
import {useTranslation} from 'react-i18next';
import ApiUtils from '../../api/api-utils';
import ChampionImage from '../common/ChampionImage';
import {clock, itemImage} from '../../services/buildHistory';
import {purchaseGroups} from '../../services/purchaseGroups';

const {Text} = Typography;
const champName = id => ApiUtils.getChampionNameById(id) || id;

export function ItemIcon({id, items, size = 32, compact = false}) {
  const [src, setSrc] = useState('');
  const item = items.get(id);
  const name = item?.name || String(id);
  useEffect(() => {
    let ignore = false;
    setSrc('');
    itemImage(id, item?.iconPath).then(url => { if (!ignore) setSrc(url); });
    return () => { ignore = true; };
  }, [id, item?.iconPath]);
  return <Tooltip title={name}>
    {src ? <img src={src} alt={name} width={size} height={size}
          style={{borderRadius: 5, verticalAlign: 'middle'}} onError={() => setSrc(null)}/>
      : <span style={{display: 'inline-block', minWidth: size, lineHeight: size + 'px', fontSize: 11}}>
          {src === null && !compact ? name : ''}
        </span>}
  </Tooltip>;
}

export function MatchLabel({match}) {
  const {t} = useTranslation();
  return <Space size={6} wrap>
    <Tag color="geekblue">{t('banPick.lanes.' + match.lane)}</Tag>
    <ChampionImage championId={match.championId} height={24} width={24}/>
    {champName(match.championId)} <Text type="secondary">vs</Text>
    <ChampionImage championId={match.enemyChampionId} height={24} width={24}/>
    {champName(match.enemyChampionId)}
    <Tag color={match.win ? 'blue' : 'red'}>{t(match.win ? 'runes.matches.win' : 'runes.matches.lose')}</Tag>
  </Space>;
}

export function BuildTimeline({steps, items}) {
  return <Space wrap size={6} align="start">
    {purchaseGroups(steps).map(({entries, time}, i) => (
      <Space key={i} size={6} align="start">
        {i > 0 && <ArrowRightOutlined style={{opacity: 0.45, marginTop: 11}}/>}
        <Space direction="vertical" align="center" size={1}>
          <Space size={3} wrap style={{maxWidth: 360, justifyContent: 'center'}}>
            {entries.map(({id, count}, j) => <span key={j}>
              <ItemIcon id={id} items={items} size={36}/>{count > 1 && ' ×' + count}
            </span>)}
          </Space>
          {time != null && <Text type="secondary" style={{fontSize: 12}}>{clock(time)}</Text>}
        </Space>
      </Space>
    ))}
  </Space>;
}

export default function BuildHistory({builds, items, onEdit, onDelete, onRecent, filter, onClear}) {
  const {t} = useTranslation();
  const [query, setQuery] = useState('');
  const shown = builds.filter(b => (!filter || (b.championId === filter.championId && b.lane === filter.lane
    && (!filter.enemyChampionId || b.enemyChampionId === filter.enemyChampionId)))
    && [b.championId, b.enemyChampionId].some(id => String(champName(id)).toLowerCase().includes(query.trim().toLowerCase())));
  return <Space direction="vertical" size="middle" style={{display: 'flex'}}>
    <Space wrap>
      {filter && <Tag closable onClose={onClear} color="blue">
        {champName(filter.championId)} · {t('banPick.lanes.' + filter.lane)}
        {filter.enemyChampionId ? ' vs ' + champName(filter.enemyChampionId) : ''}
      </Tag>}
      <Input allowClear placeholder={t('build.find')} value={query} onChange={e => setQuery(e.target.value)}/>
      <Button type="primary" onClick={onRecent}>{t('build.recent')}</Button>
    </Space>
    {!shown.length && <Empty description={t('build.none')}/>}
    {shown.map(match => <Card key={match.gameId} size="small" title={<MatchLabel match={match}/>}
      extra={<Space size={0}>
        <Button type="link" icon={<EditOutlined/>} onClick={() => onEdit(match)}>{t('runes.edit')}</Button>
        <Popconfirm title={t('build.remove')} onConfirm={() => onDelete(match)}>
          <Button type="text" danger icon={<DeleteOutlined/>} aria-label={t('runes.delete')}/>
        </Popconfirm>
      </Space>}>
      <Space direction="vertical" size={10}>
        <Space wrap>
          <Text type="secondary">{new Date(match.gameCreation).toLocaleDateString()} · {match.kda.join(' / ')} · {clock(match.duration)}</Text>
          <Space size={2}>{match.finalItems.map((id, i) => <ItemIcon key={i} items={items} id={id} size={21}/>)}</Space>
        </Space>
        <BuildTimeline steps={match.steps} items={items}/>
      </Space>
    </Card>)}
  </Space>;
}
