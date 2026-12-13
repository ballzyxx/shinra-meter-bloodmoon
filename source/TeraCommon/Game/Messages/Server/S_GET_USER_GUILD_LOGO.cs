using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

namespace Tera.Game.Messages
{
    public class S_GET_USER_GUILD_LOGO : ParsedMessage
    {
        internal S_GET_USER_GUILD_LOGO(TeraMessageReader reader) : base(reader)
        {
            var offset = reader.ReadUInt16();
            var size = reader.ReadUInt16();
            PlayerId = reader.ReadUInt32();
            GuildId = reader.ReadUInt32();
            //Debug.WriteLine("icon size:"+size+";offset:"+offset+";player:"+PlayerId+";GuildId:"+GuildId);

            if (offset==0||size < 20) {GuildLogo = EmptyLogo();return;}
            var logo = reader.ReadBytes(size);
            // A malformed logo from the server (zero/huge width, bad palette or length) must not throw:
            // an exception here used to stop the packet thread and crash the meter.
            GuildLogo = ParseLogo(logo) ?? EmptyLogo();
        }

        // TERA guild logos are small squares (64x64); a width outside this range is a broken or empty logo.
        private const int MaxLogoWidth = 512;

        private static Bitmap EmptyLogo() => new Bitmap(1, 1, PixelFormat.Format8bppIndexed);

        private static Bitmap ParseLogo(byte[] logo)
        {
            if (logo.Length < 20) { Debug.WriteLine("guild logo too short"); return null; }
            var width = BitConverter.ToInt32(logo, 8);
            var type = BitConverter.ToInt32(logo, 12);
            if (width <= 0 || width > MaxLogoWidth) { Debug.WriteLine("invalid guild logo width: " + width); return null; }

            Bitmap bitmap = null;
            try
            {
                bitmap = new Bitmap(width, width, PixelFormat.Format8bppIndexed);
                var palette = bitmap.Palette;
                int length;
                int headerSize;
                switch (type)
                {
                    case 0:
                    case 1:
                        var paletteSize = BitConverter.ToInt32(logo, 16);
                        if (paletteSize < 0 || paletteSize > palette.Entries.Length || 24 + paletteSize * 3 > logo.Length)
                        {
                            Debug.WriteLine("palette size too big");
                            bitmap.Dispose();
                            return null;
                        }
                        for (var i = 0; i < paletteSize; i++)
                        {
                            palette.Entries[i] = Color.FromArgb(logo[0x14 + i * 3], logo[0x15 + i * 3], logo[0x16 + i * 3]);
                        }
                        length = BitConverter.ToInt32(logo, paletteSize * 3 + 20);
                        headerSize = 24 + paletteSize * 3;
                        break;
                    case 2:
                    case 3:
                        for (var i = 0; i < 255; i++)
                        {
                            palette.Entries[i] = Color.FromArgb(i, i, i);
                        }
                        length = BitConverter.ToInt32(logo, 16);
                        headerSize = 20;
                        break;
                    default:
                        Debug.WriteLine("Unknown guild logo format");
                        bitmap.Dispose();
                        return null;
                }
                if (length != width * width || length > logo.Length - headerSize)
                {
                    Debug.WriteLine("length mismatch");
                    bitmap.Dispose();
                    return null;
                }
                var pixels = bitmap.LockBits(new Rectangle(0, 0, width, width), ImageLockMode.WriteOnly, bitmap.PixelFormat);
                try { Marshal.Copy(logo, logo.Length - length, pixels.Scan0, length); }
                finally { bitmap.UnlockBits(pixels); }
                bitmap.Palette = palette;
                return bitmap;
            }
            catch (Exception e)
            {
                Debug.WriteLine("Invalid guild logo: " + e.Message);
                bitmap?.Dispose();
                return null;
            }
        }
            
        public uint GuildId { get; }
        public uint PlayerId { get; }
        public Bitmap GuildLogo { get; }
    }
}