using System.Collections.Generic;
using System.Drawing;
using Tera.Game.Messages;

namespace Tera.Game
{
    public class UserLogoTracker
    {
        private Dictionary<uint, uint> _playerGuilds = new Dictionary<uint, uint>();
        private readonly Dictionary<uint, Bitmap> _guildLogos = new Dictionary<uint, Bitmap>();
        public void SetUserList(S_GET_USER_LIST message)
        {
            _playerGuilds = message.PlayerGuilds;
        }

        public void AddLogo(S_GET_USER_GUILD_LOGO message)
        {
            // free the GDI bitmap this logo replaces (the UI only converts logos synchronously, it keeps no reference)
            if (_guildLogos.TryGetValue(message.GuildId, out var old) && old != null && !ReferenceEquals(old, message.GuildLogo)) old.Dispose();
            _guildLogos[message.GuildId] = message.GuildLogo;
            _playerGuilds[message.PlayerId] = message.GuildId;
        }

        public Bitmap GetLogo(uint playerId)
        {
            uint guildId;
            _playerGuilds.TryGetValue(playerId, out guildId);
            Bitmap result;
            _guildLogos.TryGetValue(guildId, out result);
            return result;
        }
    }
}
