import React, {useEffect, useMemo, useState} from 'react';
import {Alert, Button, Divider, Input, Modal, Popconfirm, Progress, Segmented, Select, Space, Tooltip, Typography} from 'antd';
import {ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined, PlayCircleOutlined, PlusOutlined} from '@ant-design/icons';
import {useTranslation} from 'react-i18next';
import {clock, readClock, selectSteps} from '../../services/buildHistory';
import {purchaseGroups, removePurchase, swapItems} from '../../services/purchaseGroups';
import {BuildTimeline, ItemIcon, MatchLabel} from './BuildHistory';

const {ipcRenderer} = window.require('electron');
const {Text} = Typography;
const asRows = entries => purchaseGroups(entries).flatMap(group =>
  group.entries.map((e, i) => ({...e, time: clock(e.time), sameVisit: i > 0})));

export default function BuildEditor({match, items, onSave, onClose, online}) {
  const {t} = useTranslation();
  const [recorded, setRecorded] = useState(match.recorded || []);
  const [rows, setRows] = useState(() => asRows(match.steps || []));
  const [limit, setLimit] = useState(3);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const options = useMemo(() => Array.from(items.values())
    .filter(i => i.inStore || i.displayInItemSets || match.finalItems.includes(i.id) || recorded.some(e => e.id === i.id))
    .sort((a,b) => Number(b.inStore) - Number(a.inStore) || a.id - b.id)
    .map(item => ({value: item.id, label: item.name, search: (item.name + ' ' + item.id).toLowerCase()})),
    [items, match, recorded]);
  const limits = [2, 3, 0].map(n => ({value: n, label: t('build.limit' + n)}));
  useEffect(() => {
    const update = (_, value) => setProgress(value);
    ipcRenderer.on('build-progress', update);
    return () => ipcRenderer.removeListener('build-progress', update);
  }, []);
  const change = next => {
    setDirty(true);
    setRows(next);
    setError('');
  };
  const add = id => change([...rows, {id, time: '', count: 1}]);
  const patchRow = (index, patch) => change(rows.map((r, j) => index === j ? {...r, ...patch} : r));
  const addToVisit = (index, time) => {
    const updated = rows.slice();
    updated.splice(index, 0, {time, count: 1, sameVisit: true});
    change(updated);
  };
  const start = async () => {
    setProgress({stage: 'prepare'});
    setError('');
    try {
      const {events, error, warning} = await ipcRenderer.invoke('build-record', match.gameId, limit);
      if (events?.length) {
        setRecorded(events);
        change(asRows(events));
        if (limit && !events.some(e => e.core)) setError('noCore');
      }
      if (warning || error) setError(warning || error);
    } catch {
      setError('failed');
    } finally {
      setProgress(null);
    }
  };
  const groups = purchaseGroups(rows);
  const steps = groups.flatMap(group => group.entries.map(({id, count}, i) =>
    ({id, count, sameVisit: i > 0, time: readClock(group.time)})));
  const save = async () => {
    let prev = 0;
    for (const step of steps) {
      if (!step.id) return setError('missing');
      if (step.time == null) continue;
      if (!Number.isFinite(step.time) || step.time < prev || step.time > match.duration) return setError('timeError');
      prev = step.time;
    }
    setSaving(true);
    try { await onSave(steps, recorded); } catch { setError('saveFailed'); }
    finally { setSaving(false); }
  };
  const close = () => {
    if (!dirty) return onClose();
    Modal.confirm({title: t('build.discard'), okText: t('build.leave'), cancelText: t('runes.cancel'), onOk: onClose});
  };
  const renderItem = id => <Space size={6}><ItemIcon id={id} items={items} size={22} compact/>{items.get(id)?.name || id}</Space>;
  const startButton = <Button type="primary" disabled={!online || saving} icon={<PlayCircleOutlined/>}
                              onClick={rows.length ? undefined : start}>{t('build.start')}</Button>;
  return (
    <Modal open width={660} style={{top: 12}} title={<MatchLabel match={match}/>}
           styles={{body: {maxHeight: 'calc(100vh - 144px)', overflowY: 'auto', paddingRight: 6}}}
           maskClosable={false} closable={!progress && !saving} keyboard={!progress && !saving} onCancel={close}
           onOk={save} okText={t('build.save')} cancelText={t('runes.cancel')} confirmLoading={saving}
           okButtonProps={{disabled: !rows.length}}
           footer={progress ? <Button onClick={() => ipcRenderer.send('build-stop')}>{t('build.stop')}</Button> : undefined}>
      <Space direction="vertical" size={7} style={{width: '100%'}}>
        <Text type="secondary">{new Date(match.gameCreation).toLocaleString()} · {match.kda.join(' / ')} · {clock(match.duration)}</Text>
        {progress ? <>
          <Text strong>{t('build.' + progress.stage, {speed: progress.speed})} {progress.duration && clock(progress.time) + ' / ' + clock(progress.duration)}</Text>
          <Progress percent={Math.floor(progress.duration ? progress.time / progress.duration * 100 : progress.percent || 0)}/>
          <BuildTimeline steps={progress.steps || []} items={items}/>
          <Text type="secondary">{t('build.liveHint')}</Text>
        </> : <>
          <Space wrap>
            <Segmented options={limits} value={limit} onChange={setLimit}/>
            {rows.length ? <Popconfirm title={t('build.replace')} onConfirm={start} disabled={!online}>{startButton}</Popconfirm>
              : startButton}
          </Space>
          <Text type="secondary" style={{fontSize: 12}}>{t(online ? 'build.hint' : 'build.offline')}</Text>
          <Space wrap size={5}>
            <Text>{t('build.final')}</Text>
            {match.finalItems.map((id, i) =>
              <Button key={i} type="text" style={{padding: 1, height: 34}} onClick={() => add(id)}
                      aria-label={t('build.add') + ' ' + (items.get(id)?.name || id)}>
                <ItemIcon id={id} size={30} items={items}/>
              </Button>)}
            <Text type="secondary" style={{fontSize: 12}}>{t('build.quick')}</Text>
          </Space>
          <Divider style={{margin: '2px 0'}}/>
          <Space wrap>
            <Text strong>{t('build.order')}</Text>
            {recorded.length > 0 && limits.map(o =>
              <Button size="small" key={o.value} disabled={o.value > 0 && selectSteps(recorded, o.value).length < o.value}
                      onClick={() => change(asRows(selectSteps(recorded, o.value)))}>
                {o.value ? t('build.coreOnly', {n: o.value}) : t('build.allRecorded')}
              </Button>)}
          </Space>
          {error && <Alert type="warning" showIcon message={t('build.' + error, {defaultValue: t('build.failed')})}/>}
          {groups.map(({start, time, entries}, wave) => (
            <div key={start} style={{border: '1px solid rgba(128,128,128,.28)', borderRadius: 8, padding: '6px 10px'}}>
              <Space wrap size={8}>
                <Text strong>{t('build.wave', {n: wave + 1})}</Text>
                <Input placeholder="mm:ss" value={time} style={{width: 81}} maxLength={6} size="small"
                       aria-label={t('build.time')} onChange={e => patchRow(start, {time: e.target.value})}/>
                <Button type="link" size="small" icon={<PlusOutlined/>}
                        onClick={() => addToVisit(start + entries.length, time)}>{t('build.sameWave')}</Button>
                {wave > 0 && <Button size="small" type="text"
                  onClick={() => patchRow(start, {sameVisit: true})}>{t('build.merge')}</Button>}
              </Space>
              {entries.map((row, offset) => {
                const i = start + offset;
                return <div key={i} style={{display: 'flex', gap: 5, alignItems: 'center', marginTop: 5}}>
              <Select showSearch virtual value={row.id} style={{flex: 1, minWidth: 96}} placeholder={t('build.search')}
                      filterOption={(q, o) => o.search.includes(q.trim().toLowerCase())} options={options}
                      optionRender={o => renderItem(o.value)}
                      labelRender={() => row.id ? renderItem(row.id) : t('build.search')}
                      onChange={id => patchRow(i, {id, count: 1})}/>
              {row.count > 1 && <Text>×{row.count}</Text>}
              {offset > 0 && <Button size="small" type="link"
                onClick={() => patchRow(i, {sameVisit: false, time: row.time || time})}>{t('build.split')}</Button>}
              <Space.Compact>
                <Tooltip title={t('build.up')}><Button aria-label={t('build.up')} disabled={!i} icon={<ArrowUpOutlined/>}
                  onClick={() => change(swapItems(rows, i, i-1))}/></Tooltip>
                <Tooltip title={t('build.down')}><Button aria-label={t('build.down')} disabled={i === rows.length-1} icon={<ArrowDownOutlined/>}
                  onClick={() => change(swapItems(rows, i, i+1))}/></Tooltip>
              </Space.Compact>
              <Button danger type="text" aria-label={t('runes.delete')} icon={<DeleteOutlined/>}
                      onClick={() => change(removePurchase(rows, i))}/>
                </div>;
              })}
            </div>
          ))}
          <Button block type="dashed" icon={<PlusOutlined/>} onClick={() => add(undefined)}>{t('build.newWave')}</Button>
          <Text type="secondary" style={{fontSize: 12}}>{t('build.editHint')}</Text>
        </>}
      </Space>
    </Modal>
  );
}
