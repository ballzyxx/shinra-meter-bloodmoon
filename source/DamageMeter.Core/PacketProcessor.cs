using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Threading;
using System.Windows.Forms;
using System.Windows.Threading;
using DamageMeter.Database.Structures;
using DamageMeter.Processing;
using DamageMeter.Sniffing;
using DamageMeter.TeraDpsApi;
using Data;
using Data.Actions.Notify;
using Lang;
using Tera.Game;
using Tera.Game.Abnormality;
using Tera.Game.Messages;
using Message = Tera.Message;
using Tera.RichPresence;
using Tera.Sniffing;

namespace DamageMeter
{
    public class PacketProcessor
    {
        public delegate void ConnectedHandler(string serverName);

        public delegate void GuildIconEvent(Bitmap icon);

        public delegate void SetClickThrouEvent();

        public delegate void UnsetClickThrouEvent();

        public delegate void PauseEvent(bool paused);

        public delegate void UpdateUiHandler(UiUpdateMessage message);

        public event Action<bool, EntityId> DisplayGeneralDataChanged;

        private static volatile PacketProcessor _instance;
        private static readonly object _lock = new object();
        private static readonly object _pasteLock = new object();
        public ITeraSniffer Sniffer { get; }
        internal AbnormalityStorage AbnormalityStorage;

        internal readonly List<Player> MeterPlayers = new List<Player>();
        internal bool ForceUiUpdate;
        private bool _keepAlive = true;
        private long _lastTick;
        internal AbnormalityTracker AbnormalityTracker;
        public ConcurrentDictionary<UploadData, NpcEntity> BossLink = new ConcurrentDictionary<UploadData, NpcEntity>();
        public GlyphBuild Glyphs = new GlyphBuild();

        internal MessageFactory MessageFactory { get; set; }

        internal bool NeedInit = true;
        public CopyKey NeedToCopy;

        public DataExporter.Dest NeedToExport = DataExporter.Dest.None;
        public bool NeedToReset;
        public bool NeedToResetCurrent;
        public bool NeedPause;


        internal PacketProcessingFactory PacketProcessing = new PacketProcessingFactory();
        public Server Server;
        internal UserLogoTracker UserLogoTracker = new UserLogoTracker();

        private PacketProcessor()
        {
            MessageFactory = new MessageFactory();
            Sniffer = SnifferFactory.Create();
            // The sniffer raises these from its own thread. Queue them with the packets so they run on the
            // packet thread, in order with the packets around them: running them directly raced with the
            // packet thread (MessageFactory replaced while a packet was being parsed, trackers touched twice).
            /*TeraSniffer.Instance*/
            Sniffer.NewConnection += server => RunOnPacketThread(() => HandleNewConnection(server));
            /*TeraSniffer.Instance*/
            Sniffer.EndConnection += () => RunOnPacketThread(HandleEndConnection);

            if (Sniffer is ToolboxSniffer tbs)
            {
                tbs.ReleaseVersionUpdated += rv =>
                {
                    var protocolVersion = tbs.ProtocolVersion;
                    var protocolMap = tbs.ProtocolMap;
                    var clientRegion = tbs.ClientRegion;
                    RunOnPacketThread(() => OnReleaseVersionUpdated(rv, protocolVersion, protocolMap, clientRegion));
                };
            }

            AbnormalityStorage = new AbnormalityStorage();
            Initialize();
            var packetAnalysis = new Thread(PacketAnalysisLoop);
            packetAnalysis.Start();
            /*TeraSniffer.Instance*/
            Sniffer.EnableMessageStorage = BasicTeraData.Instance.WindowData.PacketsCollect;
        }

        /// <summary>
        /// Marker queued with the packets: its action runs on the packet thread when it is dequeued.
        /// </summary>
        private sealed class PacketThreadAction : Message
        {
            public PacketThreadAction(Action action) : base(DateTime.UtcNow, Tera.MessageDirection.Unspecified, new ArraySegment<byte>(new byte[2]))
            {
                Action = action;
            }

            public Action Action { get; }
        }

        private void RunOnPacketThread(Action action)
        {
            Sniffer.Packets.Enqueue(new PacketThreadAction(action));
        }

        private void OnReleaseVersionUpdated(int rv, uint protocolVersion, OpCodeNamer protocolMap, string clientRegion)
        {
            // C_LOGIN_ARBITER (sent once, at server login) sets the data language. A meter started after it never
            // gets it, and the next S_LOGIN then loads data files for language "INT" that do not exist.
            // Use the client region Toolbox reports until C_LOGIN_ARBITER sets the exact language.
            if (BasicTeraData.Instance.Servers.Language == LangEnum.INT)
            {
                var language = LanguageOfRegion(clientRegion);
                if (language != null) BasicTeraData.Instance.Servers.Language = language.Value;
            }

            // Toolbox replays C_CHECK_VERSION only to a meter that connects before a character is selected.
            // Build the opcode map from the protocol version Toolbox reports, so a meter started or reconnected
            // mid-session understands packets right away (C_CHECK_VERSION, when it comes, rebuilds the same map).
            // A reconnect with the same protocol keeps the map it has.
            if (protocolVersion != 0)
            {
                if (protocolVersion != MessageFactory.Version)
                {
                    var factory = CreateMessageFactory(protocolVersion);
                    if (factory != null) MessageFactory = factory;
                }
            }
            else if (protocolMap != null && MessageFactory.Version == 0)
            {
                // no map file of this protocol: use Toolbox's own opcode map
                MessageFactory = new MessageFactory(protocolMap, Server?.Region ?? "EU", 0);
            }
            MessageFactory.ReleaseVersion = rv;
            MessageFactory.ReloadSysMsg();
        }

        private static LangEnum? LanguageOfRegion(string region) => region switch
        {
            "EU" => LangEnum.EU_EN,
            "RU" => LangEnum.RU,
            "KR" => LangEnum.KR,
            "JP" => LangEnum.JP,
            "TW" => LangEnum.TW,
            _ => null
        };

        /// <summary>
        /// Same opcode map C_CHECK_VERSION builds, or null if the map of this version is not available.
        /// </summary>
        private MessageFactory CreateMessageFactory(uint version)
        {
            var directory = System.IO.Path.Combine(BasicTeraData.Instance.ResourceDirectory, "data/opcodes/");
            var txt = System.IO.Path.Combine(directory, $"{version}.txt");
            if (!System.IO.File.Exists(txt) && !System.IO.File.Exists(System.IO.Path.Combine(directory, $"protocol.{version}.map"))) return null;
            var opCodeNamer = new OpCodeNamer(txt);
            var sysMsgNamer = new OpCodeNamer(System.IO.Path.Combine(directory, $"smt_{version}.txt"));
            return new MessageFactory(opCodeNamer, Server?.Region ?? "EU", version, false, sysMsgNamer);
        }

        public List<NotifyFlashMessage> FlashMessage = new List<NotifyFlashMessage>();
        public PlayerTracker PlayerTracker { get; internal set; }

        public TeraData TeraData { get; internal set; }
        public NpcEntity Encounter { get; private set; }
        public NpcEntity NewEncounter { get; set; }

        public bool TimedEncounter { get; set; }

        private bool _overloaded;

        public bool Overloaded
        {
            get => _overloaded;
            private set
            {
                if (_overloaded == value) return;
                _overloaded = value;
                OverloadedChanged?.Invoke();
            }
        }

        public static PacketProcessor Instance
        {
            get
            {
                if (_instance == null)
                    lock (_lock)
                        if (_instance == null)
                            _instance = new PacketProcessor();
                return _instance;
            }
        }

        public EntityTracker EntityTracker { get; internal set; }
        public bool SendFullDetails { get; set; }

        public event SetClickThrouEvent SetClickThrouAction;
        public event GuildIconEvent GuildIconAction;
        public event UnsetClickThrouEvent UnsetClickThrouAction;
        public event PauseEvent PauseAction;
        public event Action MapChangedAction;
        public event Action OverloadedChanged;

        /// <summary>
        /// Calls <see cref="Application.Exit()"/> after disposing some objects.
        /// </summary>
        public void Exit()
        {
            if (_keepAlive)
            {
                BasicTeraData.Instance.WindowData.Save();
                BasicTeraData.Instance.WindowData.Close();
                BasicTeraData.Instance.HotkeysData.Save();
            }
            /*TeraSniffer.Instance*/
            Sniffer.Enabled = false;
            _keepAlive = false;
            Thread.Sleep(500);
            HudManager.Instance.CurrentBosses.DisposeAll();
            RichPresence.Instance.Deinitialize();
            Application.Exit();
        }

        internal void RaiseConnected(string message)
        {
            Connected?.Invoke(message);
        }

        public void RaisePause(bool pause)
        {
            PauseAction?.Invoke(pause);
        }
        public void RaiseMapChanged()
        {
            MapChangedAction?.Invoke();
        }

        public event ConnectedHandler Connected;
        public event UpdateUiHandler TickUpdated;

        /// <summary>
        /// The factory to use until the next connection's opcode map is known. In Toolbox mode the current map is kept:
        /// a reconnect to the same game connection gets no new C_CHECK_VERSION (Toolbox replays it only before a
        /// character is selected), and OnReleaseVersionUpdated or C_CHECK_VERSION replace it when the protocol changes.
        /// </summary>
        private MessageFactory FactoryBetweenConnections() =>
            Sniffer is ToolboxSniffer && MessageFactory.Version != 0 ? MessageFactory : new MessageFactory();

        protected virtual void HandleEndConnection()
        {
            NeedInit = true;
            MessageFactory = FactoryBetweenConnections();
            NotifyProcessor.Instance.S_LOAD_TOPO(null);
            RichPresence.Instance.HandleEndConnection();
            Connected?.Invoke(LP.SystemTray_No_server);
            OnGuildIconAction(null);
        }

        protected virtual void HandleNewConnection(Server server)
        {
            Server = server;
            NeedInit = true;
            MessageFactory = FactoryBetweenConnections();
            RichPresence.Instance.HandleConnected(server);
            Connected?.Invoke(server.Name);
        }

        public void Reset()
        {
            DamageTracker.Instance.Reset();
            AbnormalityStorage.ClearEnded();
            ForceUiUpdate = true;
        }

        public void ResetCurrent()
        {
            DamageTracker.Instance.DeleteEntity(Encounter);
            ForceUiUpdate = true;
        }

        private void UpdateUi(int packetsWaiting = 0)
        {
            RichPresence.Instance.SendPending();
            if (!NeedInit)
            {
                if (BasicTeraData.Instance.WindowData.EnableChat != MessageFactory.ChatEnabled)
                {
                    MessageFactory.ChatEnabled = BasicTeraData.Instance.WindowData.EnableChat;
                    if (BasicTeraData.Instance.WindowData.EnableChat)
                    {
                        AbnormalityTracker.AbnormalityAdded += NotifyProcessor.Instance.AbnormalityNotifierAdded;
                        AbnormalityTracker.AbnormalityRemoved += NotifyProcessor.Instance.AbnormalityNotifierRemoved;
                    }
                    else
                    {
                        AbnormalityTracker.AbnormalityAdded -= NotifyProcessor.Instance.AbnormalityNotifierAdded;
                        AbnormalityTracker.AbnormalityRemoved -= NotifyProcessor.Instance.AbnormalityNotifierRemoved;
                        HudManager.Instance.CurrentBosses.DisposeAll();
                    }
                    if (!PacketProcessing.Paused) PacketProcessing.Update();
                }
                NotifyProcessor.Instance.AbnormalityNotifierMissing();
            }
            _lastTick = DateTime.UtcNow.Ticks;
            var handler = TickUpdated;
            var currentBoss = Encounter;
            var timedEncounter = TimedEncounter;

            var entities = Database.Database.Instance.AllEntity();
            var filteredEntities = entities.Select(entityid => EntityTracker.GetOrNull(entityid)).OfType<NpcEntity>().Where(npc => npc.Info.Boss).ToList();
            if (packetsWaiting > 2500 && filteredEntities.Count > 1)
            {
                Database.Database.Instance.DeleteAllWhenTimeBelow(Encounter);
                entities = Database.Database.Instance.AllEntity();
                filteredEntities = entities.Select(entityid => EntityTracker.GetOrNull(entityid)).OfType<NpcEntity>().Where(npc => npc.Info.Boss).ToList();
            }

            var entityInfo = Database.Database.Instance.GlobalInformationEntity(currentBoss, timedEncounter, BasicTeraData.Instance.WindowData.DisplayTimerBasedOnAggro);
            if (currentBoss != null)
            {
                NotifyProcessor.Instance._lastBosses.TryGetValue(currentBoss.Id, out var entityHP);
                var entityDamaged = currentBoss.Info.HP - entityHP;
                entityInfo.TimeLeft = entityDamaged == 0 ? 0 : entityInfo.Interval * entityHP / entityDamaged;
            }

            Skills skills = null;
            if (SendFullDetails)
            {
                skills = Database.Database.Instance.GetSkills(entityInfo.BeginTime, entityInfo.EndTime);
                SendFullDetails = false;
            }
            var playersInfo = timedEncounter
                ? Database.Database.Instance.PlayerDamageInformation(entityInfo.BeginTime, entityInfo.EndTime)
                : Database.Database.Instance.PlayerDamageInformation(currentBoss);
            if (BasicTeraData.Instance.WindowData.MeterUserOnTop)
            {
                playersInfo = playersInfo.OrderBy(x => MeterPlayers.Contains(x.Source) ? 0 : 1).ThenByDescending(x => x.Amount).ToList();
            }

            var heals = Database.Database.Instance.PlayerHealInformation(entityInfo.BeginTime, entityInfo.EndTime);

            var flash = FlashMessage.Where(x => x != null).ToList();
            FlashMessage = new List<NotifyFlashMessage>();

            var statsSummary = new StatsSummary(playersInfo, heals, entityInfo);
            var teradpsHistory = BossLink;
            var chatbox = Chat.Instance.Get();
            var abnormals = AbnormalityStorage.Clone(currentBoss, entityInfo.BeginTime, entityInfo.EndTime);
            var uiMessage = new UiUpdateMessage(statsSummary, skills, filteredEntities, timedEncounter, abnormals, teradpsHistory, chatbox, flash, packetsWaiting);
            handler?.Invoke(uiMessage);
        }

        public void Initialize()
        {
            // no always-on anonymous upload: only the DPS sites configured (and enabled) by the user
            DataExporter.DpsServers = new List<DpsServer>();
            foreach (var dpsServer in BasicTeraData.Instance.WindowData.DpsServers)
            {
                var server = new DpsServer(dpsServer, false);
                DataExporter.DpsServers.Add(server);
            }
        }

        public void SwitchClickThrou()
        {
            if (BasicTeraData.Instance.WindowData.ClickThrou)
            {
                UnsetClickThrou();
                BasicTeraData.Instance.WindowData.ClickThrou = false;
                return;
            }
            SetClickThrou();
            BasicTeraData.Instance.WindowData.ClickThrou = true;
        }

        public void SwitchClickThrou(bool value)
        {
            if (value)
            {
                SetClickThrou();
                BasicTeraData.Instance.WindowData.ClickThrou = true;
                return;
            }
            UnsetClickThrou();
            BasicTeraData.Instance.WindowData.ClickThrou = false;
        }

        protected virtual void SetClickThrou()
        {
            SetClickThrouAction?.Invoke();
        }

        protected virtual void UnsetClickThrou()
        {
            UnsetClickThrouAction?.Invoke();
        }

        public static void CopyThread(StatsSummary stats, Skills skills, AbnormalityStorage abnormals, bool timedEncounter, CopyKey copy)
        {
            if (BasicTeraData.Instance.HotDotDatabase == null)
            {
                return; //no database loaded yet => no need to do anything
            }
            lock (_pasteLock)
            {
                var text = CopyPaste.Copy(stats, skills, abnormals, timedEncounter, copy);
                for (var i = 0; i < 3; i++)
                {
                    try
                    {
                        Clipboard.SetText(text.Item2);
                        break;
                    }
                    catch
                    {
                        Thread.Sleep(100);
                        //Ignore
                    }
                }
                CopyPaste.Paste(text.Item1);
            }
        }

        private void PacketAnalysisLoop()
        {
            try { Database.Database.Instance.DeleteAll(); }
            catch (Exception ex)
            {
                BasicTeraData.LogError(
                    ex.Message + "\r\n" + ex.StackTrace + "\r\n" + ex.Source + "\r\n" + ex + "\r\n" + ex.Data + "\r\n" + ex.InnerException + "\r\n" + ex.TargetSite,
                    true);
                MessageBox.Show(LP.MainWindow_Fatal_error);
                Exit();
            }

            RichPresence.Instance.Initialize();

            while (_keepAlive)
            {
                if (NeedToCopy != null)
                {
                    var currentBoss = Encounter;
                    var timedEncounter = TimedEncounter;

                    var entityInfo = Database.Database.Instance.GlobalInformationEntity(currentBoss, timedEncounter, BasicTeraData.Instance.WindowData.DisplayTimerBasedOnAggro);
                    var skills = Database.Database.Instance.GetSkills(entityInfo.BeginTime, entityInfo.EndTime);
                    var playersInfo = timedEncounter
                        ? Database.Database.Instance.PlayerDamageInformation(entityInfo.BeginTime, entityInfo.EndTime)
                        : Database.Database.Instance.PlayerDamageInformation(currentBoss);
                    var heals = Database.Database.Instance.PlayerHealInformation(entityInfo.BeginTime, entityInfo.EndTime);
                    var statsSummary = new StatsSummary(playersInfo, heals, entityInfo);

                    var tmpcopy = NeedToCopy;
                    var abnormals = AbnormalityStorage.Clone(currentBoss, entityInfo.BeginTime, entityInfo.EndTime);
                    var pasteThread = new Thread(() => CopyThread(statsSummary, skills, abnormals, timedEncounter, tmpcopy)) { Priority = ThreadPriority.Highest };
                    pasteThread.SetApartmentState(ApartmentState.STA);
                    pasteThread.Start();

                    NeedToCopy = null;
                }

                if (NeedToReset)
                {
                    Reset();
                    NeedToReset = false;
                }

                if (NeedToResetCurrent)
                {
                    ResetCurrent();
                    NeedToResetCurrent = false;
                }

                if (!NeedToExport.HasFlag(DataExporter.Dest.None))
                {
                    DataExporter.ManualExport(Encounter, AbnormalityStorage, NeedToExport);
                    NeedToExport = DataExporter.Dest.None;
                }

                Encounter = NewEncounter;

                var packetsWaiting = /*TeraSniffer.Instance*/Sniffer.Packets.Count;
                if (packetsWaiting > 5000)
                {
                    if (!BasicTeraData.Instance.WindowData.IgnorePacketsThreshold)
                    {
                        Pause();
                        RaisePause(true);
                    }

                    Overloaded = true;

                }
                else
                {
                    Overloaded = false;
                }

                if (NeedPause)
                {
                    Pause(false);
                    NeedPause = false;
                }

                if (ForceUiUpdate)
                {
                    UpdateUi(packetsWaiting);
                    ForceUiUpdate = false;
                }

                CheckUpdateUi(packetsWaiting);

                var successDequeue = /*TeraSniffer.Instance*/Sniffer.Packets.TryDequeue(out var obj);
                if (!successDequeue)
                {
                    Thread.Sleep(1);
                    continue;
                }
                //Thread.Sleep(100); // intentional lag

                try
                {
                    if (obj is PacketThreadAction action)
                    {
                        action.Action();
                        continue;
                    }

                    var message = MessageFactory.Create(obj);
                    if (message.GetType() == typeof(UnknownMessage)) { continue; }

                    if (!PacketProcessing.Process(message))
                    {
                        //Unprocessed packet
                    }
                }
                catch (Exception ex)
                {
                    // One malformed or unexpected packet must not kill the packet thread (and with it the meter):
                    // log it (locally, at most a few times per session) and skip it.
                    var cause = ex is System.Reflection.TargetInvocationException && ex.InnerException != null ? ex.InnerException : ex;
                    BasicTeraData.LogError($"Skipped {(obj is PacketThreadAction ? "connection event" : "packet " + obj.OpCode)}: {cause}", true, true);
                }
            }
        }

        private void Pause(bool reset = true)
        {
            PacketProcessing.Pause();
            if (reset)
            {
                Database.Database.Instance.DeleteAll();
                AbnormalityStorage = new AbnormalityStorage();
                AbnormalityTracker = new AbnormalityTracker(EntityTracker, PlayerTracker, BasicTeraData.Instance.HotDotDatabase, AbnormalityStorage, DamageTracker.Instance.Update);
                if (MessageFactory.ChatEnabled)
                {
                    AbnormalityTracker.AbnormalityAdded += NotifyProcessor.Instance.AbnormalityNotifierAdded;
                    AbnormalityTracker.AbnormalityRemoved += NotifyProcessor.Instance.AbnormalityNotifierRemoved;
                }
            }
            else
            {
                AbnormalityStorage.EndAll(DateTime.UtcNow.Ticks);
            }
            /*TeraSniffer.Instance.Packets = new ConcurrentQueue<Message>(); */
            // the queued packets are dropped, but not the connection events queued with them
            var dropped = Sniffer.Packets.ToArray();
            Sniffer.ClearPackets();
            foreach (var queuedAction in dropped.OfType<PacketThreadAction>())
            {
                try { queuedAction.Action(); }
                catch (Exception ex) { BasicTeraData.LogError("Skipped connection event: " + ex, true, true); }
            }
            HudManager.Instance.CurrentBosses.DisposeAll();
            NotifyProcessor.Instance.S_LOAD_TOPO(null);
        }

        public void CheckUpdateUi(int packetsWaiting)
        {
            var second = DateTime.UtcNow.Ticks;
            if (second - _lastTick < TimeSpan.TicksPerSecond/* / BasicTeraData.Instance.WindowData.UpdatesPerSecond*/) { return; }
            UpdateUi(packetsWaiting);
        }

        internal virtual void OnGuildIconAction(Bitmap icon)
        {
            GuildIconAction?.Invoke(icon);
        }

        public void InvokeGeneralDataDisplayChanged(bool hide, EntityId eid)
        {
            DisplayGeneralDataChanged?.Invoke(hide, eid);
        }
    }
}