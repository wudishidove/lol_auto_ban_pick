import React, {useEffect, useState} from 'react';
import {connect} from "react-redux";
import {message, Tabs} from 'antd';
import {useTranslation} from 'react-i18next';
import withErrorBoundary from "./error/withErrorBoundary";
import useChampionOptions from "../hooks/useChampionOptions";
import useRuneData from "../hooks/useRuneData";
import RuneDatabase from "./common/RuneDatabase";
import {profileSource} from "../services/runeUtils";
import {applyProfileToClient, describeApplyError} from "../services/runeApplyUtils";
import RuneProfiles from "./runes/RuneProfiles";
import RecentMatches from "./runes/RecentMatches";
import RuneProfileEditor from "./runes/RuneProfileEditor";
import BuildHistory from './runes/BuildHistory';
import BuildEditor from './runes/BuildEditor';
import {getBuilds, saveBuild, deleteBuild, loadItems} from '../services/buildHistory';

const tabKey = Object.freeze({PROFILES: 'profiles', MATCHES: 'matches', BUILDS: 'builds'});

function Runes(props) {
  const {t} = useTranslation();
  const {config} = props;
  const championOptions = useChampionOptions(config.language);
  const runeData = useRuneData(config.language);
  const [messageApi, messageHolder] = message.useMessage();
  const [activeTab, setActiveTab] = useState(tabKey.PROFILES);
  const [profiles, setProfiles] = useState([]);
  const [builds, setBuilds] = useState([]);
  const [buildMatch, setBuildMatch] = useState(null);
  const [buildFilter, setBuildFilter] = useState(null);
  const [catalog, setCatalog] = useState(new Map());
  useEffect(() => {
    getBuilds().then(setBuilds).catch(() => messageApi.error(t('build.loadFailed')));
  }, []);
  useEffect(() => {
    let ignore = false;
    loadItems(props.authPort, config.language).then(data => {
      if (!ignore) setCatalog(data);
    }).catch(() => { if (!ignore) messageApi.warning(t('build.catalog')); });
    return () => { ignore = true; };
  }, [props.authPort, config.language]);
  const showBuilds = profile => {
    setBuildFilter(profile);
    const hasHistory = builds.some(b => b.championId === profile.championId && b.lane === profile.lane
      && (!profile.enemyChampionId || b.enemyChampionId === profile.enemyChampionId));
    setActiveTab(hasHistory ? tabKey.BUILDS : tabKey.MATCHES);
  };
  // 編輯器狀態，例: {draft, notice, source}，null 代表關閉
  const [editor, setEditor] = useState(null);

  useEffect(() => {
    const loadProfiles = () => RuneDatabase.getProfiles()
      .then(setProfiles)
      .catch(error => console.error('Runes loadProfiles failed', error));
    loadProfiles();
    // 自動記錄服務存檔時也要更新畫面
    return RuneDatabase.onProfileChange(loadProfiles);
  }, []);

  const saveProfile = async (values) => {
    const {draft, source} = editor;
    const saved = await RuneDatabase.saveProfile({...values, source, gameId: draft?.gameId});
    // 要在刪舊檔之前補通用檔，把通用檔改成對位時才不會馬上又補回一份
    await RuneDatabase.saveGenericIfMissing(saved);
    // 編輯時改了 英雄/路線/對位 等於搬到新的位置，舊的那份要刪掉
    if (draft?._id && draft._id !== saved._id) await RuneDatabase.deleteProfile(draft._id);
    setEditor(null);
    messageApi.success(t('runes.saved'));
  };

  const applyProfile = async (profile) => {
    try {
      await applyProfileToClient(profile);
      messageApi.success(t('runes.applied'));
      // 選角中手動挑了設定檔，這場就不再自動套用
      if (props.runeApplyState?.gameId) {
        props.changeRuneApplyState({...props.runeApplyState, profileId: profile._id, isManual: true, error: null});
      }
    } catch (error) {
      messageApi.error(`${t('runes.applyFailed')} (${describeApplyError(error)})`, 6);
    }
  };

  const openStarEditor = (match, existingProfile) => {
    // 對戰紀錄沒有屬性碎片，先帶入同英雄同路線既有設定檔的碎片，讓使用者確認或改選
    const reference = existingProfile
      ?? profiles.find(profile => profile.lane === match.lane && profile.championId === match.championId);
    const shards = reference?.selectedPerkIds.slice(6, 9) ?? [];
    setEditor({
      source: profileSource.HISTORY,
      notice: shards.length > 0 ? t('runes.matches.shardNoticePrefilled') : t('runes.matches.shardNotice'),
      draft: {
        lane: match.lane,
        championId: match.championId,
        enemyChampionId: match.enemyChampionId,
        primaryStyleId: match.primaryStyleId,
        subStyleId: match.subStyleId,
        selectedPerkIds: [...match.perkIds, ...shards],
        spellIds: match.spellIds,
        gameId: match.gameId,
        pinned: true,
      },
    });
  };

  const items = [
    {
      key: tabKey.PROFILES,
      label: t('runes.profilesTab'),
      children: (
        <RuneProfiles config={config} profiles={profiles} runeData={runeData} championOptions={championOptions}
                      builds={builds} catalog={catalog} onBuilds={showBuilds}
                      runeApplyState={props.runeApplyState}
                      changeConfigValues={props.changeConfigValues}
                      onAdd={() => setEditor({source: profileSource.MANUAL, draft: null})}
                      onAddFor={(profile) => setEditor({
                        source: profileSource.MANUAL,
                        draft: {lane: profile.lane, championId: profile.championId},
                      })}
                      onEdit={(profile) => setEditor({source: profileSource.MANUAL, draft: profile})}
                      onDelete={(profile) => RuneDatabase.deleteProfile(profile._id)}
                      onTogglePin={(profile) => RuneDatabase.saveProfile({...profile, pinned: !profile.pinned})}
                      onSkipAutoMatchups={(profile, checked) => RuneDatabase.setSkipAutoMatchups(profile, checked)}
                      onApply={(profile) => applyProfile(profile)}
                      onGotoMatches={() => setActiveTab(tabKey.MATCHES)}/>
      ),
    },
    {
      key: tabKey.MATCHES,
      label: t('runes.matchesTab'),
      children: (
        <RecentMatches runeData={runeData} profiles={profiles} gamePhase={props.gamePhase}
                       builds={builds} onBuild={setBuildMatch} filter={buildFilter} onClear={() => setBuildFilter(null)}
                       authPort={props.authPort}
                       onStar={openStarEditor}
                       onUnstar={(profile) => RuneDatabase.deleteProfile(profile._id)}/>
      ),
    },
    {
      key: tabKey.BUILDS,
      label: t('build.title'),
      children: <BuildHistory builds={builds} items={catalog} onEdit={setBuildMatch}
                  filter={buildFilter} onClear={() => setBuildFilter(null)}
                  onRecent={() => setActiveTab(tabKey.MATCHES)}
                  onDelete={async match => {
                    try {
                      await deleteBuild(match);
                      setBuilds(await getBuilds());
                    } catch { messageApi.error(t('build.saveFailed')); }
                  }}/>,
    },
  ];

  return (
    <div>
      {messageHolder}
      <Tabs activeKey={activeTab} onChange={key => { setBuildFilter(null); setActiveTab(key); }} items={items}/>
      {buildMatch && <BuildEditor match={buildMatch} items={catalog} online={!!props.authPort}
        onClose={() => setBuildMatch(null)}
        onSave={async (steps, recorded) => {
          await saveBuild(buildMatch, steps, recorded);
          setBuilds(await getBuilds());
          setBuildMatch(null);
          setActiveTab(tabKey.BUILDS);
          messageApi.success(t('build.saved'));
        }}/>}
      <RuneProfileEditor open={!!editor} draft={editor?.draft} notice={editor?.notice}
                         existingIds={profiles.map(profile => profile._id)}
                         championOptions={championOptions} runeData={runeData}
                         onSave={saveProfile} onCancel={() => setEditor(null)}/>
    </div>
  );
}

const mapStateToProps = (state) => {
  return {
    config: state.ConfigReducer,
    gamePhase: state.GameReducer.gamePhase,
    authPort: state.AuthReducer.auth?.port,
    runeApplyState: state.GameReducer.runeApplyState,
  }
}
const mapDispatchToProp = {
  changeConfigValues(data) {
    return {
      type: "change-configValues",
      data
    }
  },
  changeRuneApplyState(data) {
    return {
      type: "change-runeApplyState",
      data
    }
  }
}

export default connect(mapStateToProps, mapDispatchToProp)(withErrorBoundary(Runes))
