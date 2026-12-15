// Copyright (c) Gothos
// Licensed under the MIT license. See LICENSE file in the project root for full license information.

//#define SERVER

using Data;
using NetworkSniffer;
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Runtime.CompilerServices;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Tera;
using Tera.Game;
using Tera.Sniffing;

namespace DamageMeter.Sniffing
{
    public static class TcpClientExtensions
    {
        /// <summary>
        /// Polls the underlying TCP client to determine whether it's connected or not.
        /// </summary>
        public static bool IsConnected(this TcpClient client)
        {
            if (!client.Client.Poll(0, SelectMode.SelectRead)) return false;
            return client.Client.Receive(new byte[1], SocketFlags.Peek) != 0;
        }
    }
    public class BaseSniffer : ITeraSniffer
    {
        public event Action<Message> MessageReceived;
        public event Action<Server> NewConnection;
        public event Action EndConnection;

        public virtual bool Enabled { get; set; }

        public ConcurrentQueue<Message> Packets { get; private set; } = new ConcurrentQueue<Message>();
        public virtual bool Connected { get; set; }

        public void ClearPackets()
        {
            Packets = new ConcurrentQueue<Message>();
        }

        public Queue<Message> GetPacketsLogsAndStop()
        {
            var tmp = PacketsCopyStorage ?? new Queue<Message>();
            EnableMessageStorage = false;
            // Wait for thread to sync, more perf than concurrentQueue
            Thread.Sleep(1);
            return tmp;
        }

        public event Action<string> Warning;

        public virtual void CleanupForcefully()
        {
            Connected = false;
            OnEndConnection();
        }

        private Queue<Message> PacketsCopyStorage;


        private bool _enableMessageStorage;
        public bool EnableMessageStorage
        {
            get => _enableMessageStorage;
            set
            {
                _enableMessageStorage = value;
                if (!_enableMessageStorage) { PacketsCopyStorage = null; }
            }
        }

        protected virtual void OnNewConnection(Server server)
        {
            PacketsCopyStorage = EnableMessageStorage ? new Queue<Message>() : null;
            NewConnection?.Invoke(server);

        }

        protected virtual void OnMessageReceived(Message message)
        {
            Packets.Enqueue(message);
            PacketsCopyStorage?.Enqueue(message);
        }

        protected virtual void OnEndConnection()
        {
            EndConnection?.Invoke();
        }

        protected virtual void OnWarning(string obj)
        {
            Warning?.Invoke(obj);
        }
    }
    public class ToolboxSniffer : BaseSniffer
    {
        private readonly bool _failed;
        private bool _enabled;
        private bool _connected;
#if SERVER
        private Thread _listenThread;
#else
        //private Thread _receiveThread;
#endif
        public event Action<int> ReleaseVersionUpdated;

        /// <summary>
        /// Client protocol version of the current connection: reported by Toolbox, or else the version of the meter's
        /// opcode map file that matches Toolbox's opcode map (0 = unknown).
        /// Set before <see cref="ReleaseVersionUpdated"/> is raised.
        /// </summary>
        public uint ProtocolVersion { get; private set; }

        /// <summary>
        /// Toolbox's opcode map of the current connection when none of the meter's map files matches it (else null).
        /// Set before <see cref="ReleaseVersionUpdated"/> is raised.
        /// </summary>
        public OpCodeNamer ProtocolMap { get; private set; }

        /// <summary>
        /// Client region reported by Toolbox for the current connection ("EU", "RU", ...; empty = unknown).
        /// Set before <see cref="ReleaseVersionUpdated"/> is raised.
        /// </summary>
        public string ClientRegion { get; private set; } = "";

        public override bool Enabled
        {
            get => _enabled;
            set
            {
                if (_enabled == value) return;
                _enabled = value;
                if (_enabled)
                {
#if SERVER
                    _listenThread.Start();
#else
                    Task.Run(ReceiveAsync);
                    //_receiveThread.Start();
#endif
                }
            }
        }

        public override bool Connected
        {
            get => _connected;
            set
            {
                if (_connected == value) return;
                _connected = value;
                if (!_connected) OnEndConnection();

            }
        }
#if SERVER
        private readonly TcpListener _dataConnection;
#else
        private TcpClient _dataConnection;
#endif
        public readonly ToolboxControlInterface ControlConnection;

        public ToolboxSniffer()
        {
#if SERVER
            _dataConnection = new TcpListener(IPAddress.Parse("127.0.0.60"), 5300);
#else
            _dataConnection = new TcpClient();
#endif
            ControlConnection = new ToolboxControlInterface("http://127.0.0.61:5300");

            try

            {
#if SERVER
                _dataConnection.Start();
                _listenThread = new Thread(Listen);
#endif
            }
            catch (Exception e)
            {
                //Log.F($"Failed to start Toolbox sniffer: {e}");
                _failed = true;
            }
        }
#if SERVER
        private async void Listen()
        {
            if (_failed) return;
            while (Enabled)
            {
                var client = await _dataConnection.AcceptTcpClientAsync();
                var resp = await ControlConnection.GetServerId();
                if (resp != 0)
                {
                    await ControlConnection.AddHooks(MessageFactory.OpcodesList);
                    //PacketAnalyzer.Factory.ReleaseVersion = await ControlConnection.GetReleaseVersion(); //todo: needed?
                    /*NewConnection?.Invoke(Game.DB.ServerDatabase.GetServer(resp)); */OnNewConnection(BasicTeraData.Instance.Servers.GetServer(resp));
                    var rv = await ControlConnection.GetReleaseVersion(); //todo: needed?
                    ReleaseVersionUpdated?.Invoke(rv);
                }
                var stream = client.GetStream();
                while (true)
                {
                    Connected = true;
                    try
                    {
                        var lenBuf = new byte[2];
                        stream.Read(lenBuf, 0, 2);
                        var len = BitConverter.ToUInt16(lenBuf, 0);
                        if (len <= 2)
                        {
                            if (!client.IsConnected())
                            {
                                client.Close();
                                Connected = false;
                                break;
                            }
                            continue;
                        }
                        var length = len - 2;
                        var dataBuf = new byte[length];

                        var progress = 0;
                        while (progress < length)
                        {
                            progress += stream.Read(dataBuf, progress, length - progress);
                        }
                        //MessageReceived?.Invoke(new Message(DateTime.Now, dataBuf));
                        OnMessageReceived(new Message(DateTime.UtcNow, MessageDirection.Unspecified, new ArraySegment<byte>(dataBuf)));

                    }
                    catch
                    {
                        Connected = false;
                        client.Close();
                        //Log.F($"Disconnected: {e}");
                    }
                }
            }
        }
#else
        private async Task ReceiveAsync()
        {
            if (_failed) return;

            while (Enabled)
            {
                try
                {
                    var resp = await ControlConnection.GetServerId();
                    if (resp == 0)
                    {
                        await Task.Delay(100);
                        continue;
                    }
                    // getReleaseVersion fails (returns 0) while Toolbox has no game connection yet;
                    // parsing with a wrong release version gives garbage, so wait and retry instead
                    var rv = await ControlConnection.GetReleaseVersion();
                    if (rv <= 0)
                    {
                        await Task.Delay(1000);
                        continue;
                    }
                    // lets the meter load its opcode map without C_CHECK_VERSION, which Toolbox only replays
                    // to a meter that connects before a character is selected
                    var pv = await ControlConnection.GetProtocolVersion();
                    OpCodeNamer protocolMap = null;
                    // external-interface's getProtocolVersion returns nothing (it reads a property Toolbox's network mod
                    // does not have): ask for Toolbox's opcode map instead (dumpMapSync) and find which map file it is
                    if (pv == 0) (pv, protocolMap) = await ProtocolOfToolboxMap(ControlConnection, Path.Combine(BasicTeraData.Instance.ResourceDirectory, "data/opcodes/"));
                    if (pv != 0) await EnsureOpcodeMap(pv);
                    ProtocolVersion = pv;
                    ProtocolMap = protocolMap;
                    ClientRegion = await ControlConnection.GetLanguage();
                    await ControlConnection.AddHooks(MessageFactory.OpcodesList);
                    OnNewConnection(BasicTeraData.Instance.Servers.GetServer(resp));
                    ReleaseVersionUpdated?.Invoke(rv);
                    _dataConnection = new TcpClient();
                    await _dataConnection.ConnectAsync("127.0.0.60", 5301);
                    var stream = _dataConnection.GetStream();

                    Connected = true;
                    var lenBuf = new byte[2];
                    while (Connected)
                    {
                        // a short read must not shift the stream: read exactly the 2-byte length, then the packet
                        if (!ReadExactly(stream, lenBuf, 2)) break; // Toolbox closed the connection
                        var len = BitConverter.ToUInt16(lenBuf, 0);
                        if (len <= 2) break; // not a valid packet length: the stream is out of sync, reconnect
                        var length = len - 2;
                        var dataBuf = new byte[length];
                        if (!ReadExactly(stream, dataBuf, length)) break;
                        OnMessageReceived(new Message(DateTime.UtcNow, MessageDirection.Unspecified, new ArraySegment<byte>(dataBuf)));
                    }
                }
                catch (Exception e)
                {
                    // e.g. the data port is not open yet or the connection was reset: retry below
                    BasicTeraData.LogError("Toolbox connection error: " + e.Message, true, true);
                }

                try { _dataConnection?.Close(); }
                catch { /* already closed */ }
                Connected = false;
                if (Enabled) await Task.Delay(1000);
            }
        }

        /// <summary>
        /// Asks Toolbox to write the opcode map of this protocol version if the meter does not have it.
        /// </summary>
        private async Task EnsureOpcodeMap(uint version)
        {
            var directory = Path.Combine(BasicTeraData.Instance.ResourceDirectory, "data/opcodes/");
            var map = Path.Combine(directory, $"protocol.{version}.map");
            if (File.Exists(map) || File.Exists(Path.Combine(directory, $"{version}.txt"))) return;
            await ControlConnection.DumpMap(map, "protocol");
        }

        /// <summary>
        /// Asks Toolbox for the opcode map of the current connection and looks for the meter's map file in
        /// <paramref name="directory"/> that agrees with it. Returns that file's protocol version, or 0 and Toolbox's
        /// map when no file agrees, or 0 and null when Toolbox gives no usable map.
        /// </summary>
        internal static async Task<(uint version, OpCodeNamer map)> ProtocolOfToolboxMap(ToolboxControlInterface control, string directory)
        {
            var file = Path.Combine(Path.GetTempPath(), $"ShinraMeter-toolbox-protocol-{Process.GetCurrentProcess().Id}.map");
            try
            {
                if (!await control.DumpMap(file, "protocol") || !File.Exists(file)) return (0, null);
                var toolbox = new OpCodeNamer(file);
                if (toolbox.GetCode("S_LOGIN") == 0) return (0, null); // empty map
                // Only the opcodes the meter reads count. A map file that gives none of them another code than Toolbox
                // is the same protocol (it may lack a few that Toolbox knows: the meter then reads them as it always
                // did with that file); if several do, the one that knows the most of them wins.
                var names = MessageFactory.OpcodesList.Concat(new[] { "C_CHECK_VERSION", "C_LOGIN_ARBITER" }).ToList();
                uint best = 0;
                var bestScore = 0;
                foreach (var path in Directory.EnumerateFiles(directory).OrderBy(x => x))
                {
                    var m = Regex.Match(Path.GetFileName(path), @"^(?:protocol\.(\d+)\.map|(\d+)\.txt)$");
                    if (!m.Success || !uint.TryParse(m.Groups[1].Success ? m.Groups[1].Value : m.Groups[2].Value, out var version)) continue;
                    var mine = new OpCodeNamer(path);
                    var codes = names.Select(n => (mine: mine.GetCode(n), toolbox: toolbox.GetCode(n))).ToList();
                    if (codes.Any(c => c.mine != 0 && c.toolbox != 0 && c.mine != c.toolbox)) continue;
                    var score = codes.Count(c => c.mine != 0 && c.mine == c.toolbox);
                    if (mine.GetCode("S_LOGIN") == 0 || score <= bestScore) continue;
                    best = version;
                    bestScore = score;
                }
                return best != 0 ? (best, null) : (0, toolbox);
            }
            catch (Exception e)
            {
                BasicTeraData.LogError("Toolbox opcode map: " + e.Message, true, true);
                return (0, null);
            }
            finally
            {
                try { File.Delete(file); }
                catch { /* not written */ }
            }
        }

        /// <summary>
        /// Reads exactly <paramref name="count"/> bytes. Returns false when the stream ends first.
        /// </summary>
        private static bool ReadExactly(Stream stream, byte[] buffer, int count)
        {
            var read = 0;
            while (read < count)
            {
                var n = stream.Read(buffer, read, count - read);
                if (n <= 0) return false;
                read += n;
            }
            return true;
        }
#endif
    }
    public class TeraSniffer : BaseSniffer
    {
        //private static TeraSniffer _instance;

        // Only take this lock in callbacks from tcp sniffing, not in code that can be called by the user.
        // Otherwise this could cause a deadlock if the user calls such a method from a callback that already holds a lock
        //private readonly object _eventLock = new object();
        private readonly IpSniffer _ipSniffer;

        private readonly ConcurrentDictionary<TcpConnection, byte> _isNew = new ConcurrentDictionary<TcpConnection, byte>();

        private readonly Dictionary<string, Server> _serversByIp;
        private TcpConnection _clientToServer;
        private ConnectionDecrypter _decrypter;
        private MessageSplitter _messageSplitter;
        private TcpConnection _serverToClient;
        public int ClientProxyOverhead;
        public int ServerProxyOverhead;

        private bool _connected;
        public override bool Connected
        {
            get => _connected;
            set
            {
                _connected = value;
                _isNew.Keys.ToList().ForEach(x => x.RemoveCallback());
                _isNew.Clear();
            }
        }

        public TeraSniffer()
        {
            var servers = BasicTeraData.Instance.Servers;
            _serversByIp = servers.GetServersByIp();

            if (BasicTeraData.Instance.WindowData.CaptureMode == CaptureMode.Npcap)
            {
                var netmasks = _serversByIp.Keys.Select(s => string.Join(".", s.Split('.').Take(3)) + ".0/24").Distinct().ToArray();

                var filter = string.Join(" or ", netmasks.Select(x => $"(net {x})"));
                filter = "tcp and (" + filter + ")";

                try //fallback to raw sockets if no winpcap available
                {
                    _ipSniffer = new IpSnifferWinPcap(filter);
                    ((IpSnifferWinPcap)_ipSniffer).Warning += OnWarning;
                }
                catch { _ipSniffer = new IpSnifferRawSocketMultipleInterfaces(); }
            }
            else { _ipSniffer = new IpSnifferRawSocketMultipleInterfaces(); }

            var tcpSniffer = new TcpSniffer(_ipSniffer);
            tcpSniffer.NewConnection += HandleNewConnection;
            tcpSniffer.EndConnection += HandleEndConnection;
        }

        //public static TeraSniffer Instance => _instance ?? (_instance = new TeraSniffer());

        // IpSniffer has its own locking, so we need no lock here.
        public override bool Enabled
        {
            get => _ipSniffer.Enabled;
            set => _ipSniffer.Enabled = value;
        }

        public override void CleanupForcefully()
        {
            _clientToServer?.RemoveCallback();
            _serverToClient?.RemoveCallback();
            base.CleanupForcefully();
            //_instance.Enabled = false;
            //_instance = null;
        }

        private void HandleEndConnection(TcpConnection connection)
        {
            if (connection == _clientToServer || connection == _serverToClient)
            {
                _clientToServer?.RemoveCallback();
                _serverToClient?.RemoveCallback();
                Connected = false;
                OnEndConnection();
            }
            else connection.RemoveCallback();
            connection.DataReceived -= HandleTcpDataReceived;
        }

        // called from the tcp sniffer, so it needs to lock
        private void HandleNewConnection(TcpConnection connection)
        {
            {
                if (Connected || !_serversByIp.ContainsKey(connection.Destination.Address.ToString()) &&
                    !_serversByIp.ContainsKey(connection.Source.Address.ToString())) { return; }
                _isNew.TryAdd(connection, 1);
                connection.DataReceived += HandleTcpDataReceived;
            }
        }

        // called from the tcp sniffer, so it needs to lock
        private void HandleTcpDataReceived(TcpConnection connection, byte[] data, int needToSkip)
        {
            {
                if (data.Length == 0)
                {
                    if (needToSkip == 0 || !(connection == _clientToServer || connection == _serverToClient)) { return; }
                    _decrypter?.Skip(connection == _clientToServer ? MessageDirection.ClientToServer : MessageDirection.ServerToClient, needToSkip);
                    return;
                }
                if (!Connected && _isNew.ContainsKey(connection))
                {
                    if (_serversByIp.ContainsKey(connection.Source.Address.ToString()) && data.Take(4).SequenceEqual(new byte[] { 1, 0, 0, 0 }))
                    {
                        byte q;
                        _isNew.TryRemove(connection, out q);
                        var server = _serversByIp[connection.Source.Address.ToString()];
                        _serverToClient = connection;
                        _clientToServer = null;

                        ServerProxyOverhead = (int)connection.BytesReceived;
                        _decrypter = new ConnectionDecrypter(server.Region);
                        _decrypter.ClientToServerDecrypted += HandleClientToServerDecrypted;
                        _decrypter.ServerToClientDecrypted += HandleServerToClientDecrypted;

                        _messageSplitter = new MessageSplitter();
                        _messageSplitter.MessageReceived += HandleMessageReceived;
                        _messageSplitter.Resync += OnResync;
                    }
                    if (_serverToClient != null && _clientToServer == null && _serverToClient.Destination.Equals(connection.Source) &&
                        _serverToClient.Source.Equals(connection.Destination))
                    {
                        ClientProxyOverhead = (int)connection.BytesReceived;
                        byte q;
                        _isNew.TryRemove(connection, out q);
                        _clientToServer = connection;
                        var server = _serversByIp[connection.Destination.Address.ToString()];
                        _isNew.Clear();
                        OnNewConnection(server);
                    }
                    if (connection.BytesReceived > 0x10000) //if received more bytes but still not recognized - not interesting.
                    {
                        byte q;
                        _isNew.TryRemove(connection, out q);
                        connection.DataReceived -= HandleTcpDataReceived;
                        connection.RemoveCallback();
                    }
                }

                if (!(connection == _clientToServer || connection == _serverToClient)) { return; }
                if (_decrypter == null) { return; }

                if (!_decrypter.Initialized)
                {
                    try
                    {
                        if (connection == _clientToServer) { _decrypter.ClientToServer(data, needToSkip); }
                        else { _decrypter.ServerToClient(data, needToSkip); }
                    }
                    catch (Exception e)
                    {
                        BasicTeraData.LogError(e.Message + "\r\n" + e.StackTrace, true);
                        CleanupForcefully();
                    }
                    return;
                }
                if (connection == _clientToServer) { _decrypter.ClientToServer(data, needToSkip); }
                else { _decrypter.ServerToClient(data, needToSkip); }
            }
        }

        private void OnResync(MessageDirection direction, int skipped, int size)
        {
            BasicTeraData.LogError("Resync occured " + direction + ", skipped:" + skipped + ", block size:" + size, false, true);
        }

        // called indirectly from HandleTcpDataReceived, so the current thread already holds the lock
        private void HandleMessageReceived(Message message)
        {
            OnMessageReceived(message);
        }

        // called indirectly from HandleTcpDataReceived, so the current thread already holds the lock
        private void HandleServerToClientDecrypted(byte[] data)
        {
            _messageSplitter.ServerToClient(DateTime.UtcNow, data);
        }

        // called indirectly from HandleTcpDataReceived, so the current thread already holds the lock
        private void HandleClientToServerDecrypted(byte[] data)
        {
            _messageSplitter.ClientToServer(DateTime.UtcNow, data);
        }
    }
}