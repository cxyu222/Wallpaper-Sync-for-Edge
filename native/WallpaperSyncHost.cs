using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Win32;

namespace WallpaperSync
{
    internal sealed class MediaInfo
    {
        public string Path;
        public string Kind;
        public string SourceType;
        public string Title;
        public string Version;
    }

    internal static class Program
    {
        private const string DebugMediaEnvironmentVariable = "WE_SYNC_DEBUG_MEDIA";
        private const int MaxNativeMessageBytes = 1024 * 1024;

        private static readonly object StateLock = new object();
        private static readonly object LogLock = new object();
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 4 * 1024 * 1024 };
        private static readonly string[] WallpaperProcessNames = new string[] { "wallpaper64", "wallpaper32" };

        private static readonly HashSet<string> ImageExtensions = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            ".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".avif", ".apng"
        };

        private static readonly HashSet<string> VideoExtensions = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            ".mp4", ".webm", ".m4v", ".mov"
        };

        private static MediaInfo _current;
        private static MediaServer _server;
        private static string _token;
        private static int _port;
        private static string _logPath;
        private static Stream _standardInput;
        private static Stream _standardOutput;

        private static int Main(string[] args)
        {
            _logPath = Path.Combine(GetLocalAppDataDirectory(), "host.log");
            try
            {
                Directory.CreateDirectory(GetLocalAppDataDirectory());
                RotateLog();
                AppDomain.CurrentDomain.UnhandledException += OnUnhandledException;
                Log("host starting");
            }
            catch
            {
                // Logging must never prevent the host from running.
            }

            try
            {
                _standardInput = Console.OpenStandardInput();
                _standardOutput = Console.OpenStandardOutput();
                _token = CreateToken();
                _server = new MediaServer(delegate { return GetCurrentMediaPath(); }, _token);
                _server.Start();
                _port = _server.Port;
                Log("media server listening on 127.0.0.1:" + _port.ToString(CultureInfo.InvariantCulture));

                while (true)
                {
                    string requestText = ReadNativeMessage();
                    if (requestText == null)
                    {
                        break;
                    }

                    Dictionary<string, object> request = null;
                    try
                    {
                        request = Json.Deserialize<Dictionary<string, object>>(requestText);
                    }
                    catch (Exception ex)
                    {
                        Log("invalid native request: " + ex.Message);
                    }

                    string command = GetString(request, "cmd");
                    if (command == "init" || command == "refresh")
                    {
                        SendNativeMessage(BuildMediaResponse());
                    }
                    else if (command == "ping")
                    {
                        Dictionary<string, object> pong = new Dictionary<string, object>();
                        pong["ok"] = true;
                        pong["code"] = "PONG";
                        SendNativeMessage(pong);
                    }
                    else if (command == "shutdown")
                    {
                        Dictionary<string, object> bye = new Dictionary<string, object>();
                        bye["ok"] = true;
                        SendNativeMessage(bye);
                        break;
                    }
                    else
                    {
                        SendNativeMessage(BuildErrorResponse("BAD_COMMAND", "Unknown native command.", null));
                    }
                }
            }
            catch (Exception ex)
            {
                Log("fatal: " + ex);
            }
            finally
            {
                if (_server != null)
                {
                    _server.Stop();
                }
                Log("host stopped");
            }

            return 0;
        }

        private static void OnUnhandledException(object sender, UnhandledExceptionEventArgs e)
        {
            try
            {
                Log("unhandled: " + Convert.ToString(e.ExceptionObject, CultureInfo.InvariantCulture));
            }
            catch
            {
            }
        }

        private static Dictionary<string, object> BuildMediaResponse()
        {
            string errorCode;
            string errorMessage;
            string sourceType;
            MediaInfo media;
            if (!ResolveCurrentMedia(out media, out errorCode, out errorMessage, out sourceType))
            {
                lock (StateLock)
                {
                    _current = null;
                }
                return BuildErrorResponse(errorCode, errorMessage, sourceType);
            }

            lock (StateLock)
            {
                _current = media;
            }

            string version = Uri.EscapeDataString(media.Version);
            Dictionary<string, object> response = new Dictionary<string, object>();
            response["ok"] = true;
            response["kind"] = media.Kind;
            response["sourceType"] = media.SourceType;
            response["title"] = media.Title;
            response["id"] = MakeMediaId(media.Path, media.Version);
            response["url"] = "http://127.0.0.1:" + _port.ToString(CultureInfo.InvariantCulture) +
                              "/media?token=" + _token + "&v=" + version;
            return response;
        }

        private static Dictionary<string, object> BuildErrorResponse(string code, string message, string sourceType)
        {
            Dictionary<string, object> response = new Dictionary<string, object>();
            response["ok"] = false;
            response["code"] = code;
            response["message"] = message ?? "";
            if (!string.IsNullOrEmpty(sourceType))
            {
                response["sourceType"] = sourceType;
            }
            return response;
        }

        private static string GetCurrentMediaPath()
        {
            lock (StateLock)
            {
                return _current == null ? null : _current.Path;
            }
        }

        private static bool ResolveCurrentMedia(out MediaInfo media, out string errorCode, out string errorMessage, out string sourceType)
        {
            media = null;
            errorCode = null;
            errorMessage = null;
            sourceType = null;

            string path = null;
            string debugPath = Environment.GetEnvironmentVariable(DebugMediaEnvironmentVariable);
            if (!string.IsNullOrWhiteSpace(debugPath))
            {
                path = Unquote(RemoveBom(debugPath.Trim()));
                Log("using debug media: " + path);
                if (!File.Exists(path))
                {
                    errorCode = "DEBUG_MEDIA_NOT_FOUND";
                    errorMessage = "WE_SYNC_DEBUG_MEDIA points to a missing file.";
                    return false;
                }
            }
            else
            {
                string weExecutable = null;
                bool running = false;
                if (!FindWallpaperEngine(out weExecutable, out running, out errorCode, out errorMessage))
                {
                    return false;
                }
                if (string.IsNullOrEmpty(weExecutable))
                {
                    errorCode = "WE_NOT_FOUND";
                    errorMessage = "Could not locate wallpaper64.exe or wallpaper32.exe.";
                    return false;
                }

                string configError;
                if (TryReadWallpaperFromConfig(weExecutable, out path, out configError))
                {
                    Log("using config wallpaper: " + path + " (engine running: " + running.ToString() + ")");
                }
                else
                {
                    Log("config wallpaper lookup failed: " + (configError ?? "unknown"));
                    if (!running)
                    {
                        errorCode = "WE_NOT_RUNNING";
                        errorMessage = "Wallpaper Engine is not running and config.json had no usable wallpaper.";
                        return false;
                    }

                    byte[] standardOutput;
                    byte[] standardError;
                    bool timedOut;
                    if (!RunGetWallpaper(weExecutable, out standardOutput, out standardError, out timedOut, out errorMessage))
                    {
                        errorCode = timedOut ? "CLI_TIMEOUT" : "CLI_FAILED";
                        Log("getWallpaper failed: " + (errorMessage ?? "unknown"));
                        return false;
                    }

                    path = ExtractWallpaperPath(standardOutput);
                    if (path == null)
                    {
                        string details = DescribeOutput(standardOutput, standardError);
                        Log("getWallpaper did not yield a path. " + details);
                        errorCode = "NO_WALLPAPER";
                        errorMessage = "Wallpaper Engine did not return a usable wallpaper path.";
                        return false;
                    }
                    Log("using CLI wallpaper: " + path);
                }
            }

            if (!File.Exists(path))
            {
                errorCode = "WALLPAPER_FILE_MISSING";
                errorMessage = "The wallpaper file does not exist.";
                return false;
            }

            string extension = Path.GetExtension(path);
            if (extension == null)
            {
                extension = "";
            }
            extension = extension.ToLowerInvariant();

            string kind;
            string resolvedSourceType;
            if (extension == ".gif")
            {
                kind = "gif";
                resolvedSourceType = "image";
            }
            else if (ImageExtensions.Contains(extension))
            {
                kind = "image";
                resolvedSourceType = "image";
            }
            else if (VideoExtensions.Contains(extension))
            {
                kind = "video";
                resolvedSourceType = "video";
            }
            else if (extension == ".pkg" || extension == ".json" || extension == ".scene")
            {
                sourceType = "scene";
                errorCode = "UNSUPPORTED_TYPE";
                errorMessage = "Scene wallpapers are not supported in this version.";
                return false;
            }
            else if (extension == ".html" || extension == ".htm")
            {
                sourceType = "web";
                errorCode = "UNSUPPORTED_TYPE";
                errorMessage = "Web wallpapers are not supported in this version.";
                return false;
            }
            else if (extension == ".mkv" || extension == ".avi" || extension == ".wmv" || extension == ".flv")
            {
                sourceType = "video";
                errorCode = "UNSUPPORTED_VIDEO_FORMAT";
                errorMessage = "Edge cannot play this video container directly.";
                return false;
            }
            else
            {
                sourceType = null;
                errorCode = "UNSUPPORTED_TYPE";
                errorMessage = "Unsupported wallpaper type: " + extension;
                return false;
            }

            media = new MediaInfo();
            media.Path = path;
            media.Kind = kind;
            media.SourceType = resolvedSourceType;
            media.Title = ReadWallpaperTitle(path);
            media.Version = MakeVersion(path);
            return true;
        }

        private static bool FindWallpaperEngine(out string executable, out bool running, out string errorCode, out string errorMessage)
        {
            executable = null;
            running = false;
            errorCode = null;
            errorMessage = null;

            string processExecutable = null;
            foreach (string processName in WallpaperProcessNames)
            {
                Process[] processes = null;
                try
                {
                    processes = Process.GetProcessesByName(processName);
                    if (processes.Length > 0)
                    {
                        running = true;
                        foreach (Process process in processes)
                        {
                            try
                            {
                                if (processExecutable == null)
                                {
                                    string candidate = process.MainModule.FileName;
                                    if (!string.IsNullOrEmpty(candidate) && File.Exists(candidate))
                                    {
                                        processExecutable = candidate;
                                    }
                                }
                            }
                            catch
                            {
                            }
                        }
                    }
                }
                catch
                {
                }
                finally
                {
                    if (processes != null)
                    {
                        foreach (Process process in processes)
                        {
                            try
                            {
                                process.Dispose();
                            }
                            catch
                            {
                            }
                        }
                    }
                }
            }

            string environmentExecutable = Environment.GetEnvironmentVariable("WE_SYNC_WE_EXE");
            if (!string.IsNullOrWhiteSpace(environmentExecutable) && File.Exists(environmentExecutable))
            {
                executable = environmentExecutable;
                return true;
            }

            if (processExecutable != null)
            {
                executable = processExecutable;
                return true;
            }

            executable = LocateInstalledWallpaperEngine();
            if (executable == null)
            {
                running = false;
                errorCode = "WE_NOT_FOUND";
                errorMessage = "Could not find a Wallpaper Engine installation.";
                return false;
            }

            return true;
        }

        private static bool TryReadWallpaperFromConfig(string weExecutable, out string wallpaperPath, out string error)
        {
            wallpaperPath = null;
            error = null;

            string engineDirectory = Path.GetDirectoryName(weExecutable);
            if (string.IsNullOrEmpty(engineDirectory))
            {
                error = "Could not determine the Wallpaper Engine directory.";
                return false;
            }

            string configPath = Path.Combine(engineDirectory, "config.json");
            if (!File.Exists(configPath))
            {
                error = "config.json was not found.";
                return false;
            }

            Dictionary<string, object> root;
            try
            {
                root = Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(configPath, Encoding.UTF8));
            }
            catch (Exception ex)
            {
                error = "config.json could not be parsed: " + ex.Message;
                return false;
            }

            if (root == null)
            {
                error = "config.json was empty.";
                return false;
            }

            Dictionary<string, object> profile = null;
            string currentUserName = Environment.UserName;
            foreach (KeyValuePair<string, object> entry in root)
            {
                if (entry.Key.StartsWith("?", StringComparison.Ordinal))
                {
                    continue;
                }

                Dictionary<string, object> candidate = entry.Value as Dictionary<string, object>;
                if (candidate == null)
                {
                    continue;
                }

                if (profile == null)
                {
                    profile = candidate;
                }
                if (string.Equals(entry.Key, currentUserName, StringComparison.OrdinalIgnoreCase))
                {
                    profile = candidate;
                    break;
                }
            }

            if (profile == null)
            {
                error = "No user profile was found in config.json.";
                return false;
            }

            Dictionary<string, object> general = GetDictionary(profile, "general");
            Dictionary<string, object> wallpaperConfig = GetDictionary(general, "wallpaperconfig");
            Dictionary<string, object> selected = GetDictionary(wallpaperConfig, "selectedwallpapers");
            if (selected == null)
            {
                error = "selectedwallpapers was not found in config.json.";
                return false;
            }

            Dictionary<string, object> monitor = GetDictionary(selected, "Monitor0");
            if (monitor == null)
            {
                foreach (KeyValuePair<string, object> entry in selected)
                {
                    Dictionary<string, object> candidate = entry.Value as Dictionary<string, object>;
                    if (candidate != null && candidate.ContainsKey("file"))
                    {
                        monitor = candidate;
                        break;
                    }
                }
            }

            if (monitor == null)
            {
                error = "No monitor wallpaper entry was found in config.json.";
                return false;
            }

            string file = GetString(monitor, "file");
            if (string.IsNullOrWhiteSpace(file))
            {
                error = "The monitor wallpaper entry had no file path.";
                return false;
            }

            wallpaperPath = file.Trim();
            return true;
        }

        private static Dictionary<string, object> GetDictionary(Dictionary<string, object> dictionary, string key)
        {
            if (dictionary == null || !dictionary.ContainsKey(key))
            {
                return null;
            }
            return dictionary[key] as Dictionary<string, object>;
        }

        private static string LocateInstalledWallpaperEngine()
        {
            List<string> libraries = new List<string>();

            string steamPath = null;
            try
            {
                object value = Registry.GetValue(@"HKEY_CURRENT_USER\Software\Valve\Steam", "SteamPath", null);
                steamPath = value as string;
            }
            catch
            {
            }

            if (!string.IsNullOrWhiteSpace(steamPath))
            {
                steamPath = NormalizeDirectory(steamPath);
                AddUnique(libraries, steamPath);

                string vdf = Path.Combine(steamPath, "steamapps", "libraryfolders.vdf");
                try
                {
                    if (File.Exists(vdf))
                    {
                        string text = File.ReadAllText(vdf, Encoding.UTF8);
                        MatchCollection matches = Regex.Matches(text, "\"path\"\\s+\"([^\"]+)\"", RegexOptions.IgnoreCase);
                        foreach (Match match in matches)
                        {
                            if (match.Groups.Count > 1)
                            {
                                string library = UnescapeVdfPath(match.Groups[1].Value);
                                AddUnique(libraries, NormalizeDirectory(library));
                            }
                        }
                    }
                }
                catch
                {
                }
            }

            AddUnique(libraries, NormalizeDirectory(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Steam")));
            AddUnique(libraries, NormalizeDirectory(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Steam")));

            foreach (string library in libraries)
            {
                if (string.IsNullOrEmpty(library))
                {
                    continue;
                }

                string engineDirectory = Path.Combine(library, "steamapps", "common", "wallpaper_engine");
                string executable64 = Path.Combine(engineDirectory, "wallpaper64.exe");
                if (File.Exists(executable64))
                {
                    return executable64;
                }
                string executable32 = Path.Combine(engineDirectory, "wallpaper32.exe");
                if (File.Exists(executable32))
                {
                    return executable32;
                }
            }

            return null;
        }

        private static string UnescapeVdfPath(string value)
        {
            if (value == null)
            {
                return null;
            }
            return value.Replace("\\\\", "\\").Replace('/', '\\');
        }

        private static string NormalizeDirectory(string value)
        {
            if (string.IsNullOrWhiteSpace(value))
            {
                return null;
            }
            string result = value.Trim().Trim('"').Replace('/', '\\');
            if (result.Length > 3 && result.EndsWith("\\", StringComparison.Ordinal))
            {
                result = result.Substring(0, result.Length - 1);
            }
            return result;
        }

        private static void AddUnique(List<string> list, string value)
        {
            if (string.IsNullOrWhiteSpace(value))
            {
                return;
            }
            foreach (string existing in list)
            {
                if (string.Equals(existing, value, StringComparison.OrdinalIgnoreCase))
                {
                    return;
                }
            }
            list.Add(value);
        }

        private static bool RunGetWallpaper(string executable, out byte[] standardOutput, out byte[] standardError, out bool timedOut, out string errorMessage)
        {
            standardOutput = new byte[0];
            standardError = new byte[0];
            timedOut = false;
            errorMessage = null;

            Process process = new Process();
            try
            {
                ProcessStartInfo startInfo = new ProcessStartInfo();
                startInfo.FileName = executable;
                startInfo.Arguments = "-control getWallpaper";
                startInfo.WorkingDirectory = Path.GetDirectoryName(executable);
                startInfo.UseShellExecute = false;
                startInfo.CreateNoWindow = true;
                startInfo.RedirectStandardOutput = true;
                startInfo.RedirectStandardError = true;
                startInfo.RedirectStandardInput = false;
                process.StartInfo = startInfo;
                process.Start();

                Task<byte[]> outputTask = Task.Factory.StartNew<byte[]>(delegate
                {
                    return ReadAllBytes(process.StandardOutput.BaseStream);
                });
                Task<byte[]> errorTask = Task.Factory.StartNew<byte[]>(delegate
                {
                    return ReadAllBytes(process.StandardError.BaseStream);
                });

                if (!process.WaitForExit(7000))
                {
                    timedOut = true;
                    try
                    {
                        process.Kill();
                    }
                    catch
                    {
                    }
                    try
                    {
                        process.WaitForExit(1500);
                    }
                    catch
                    {
                    }
                }

                if (outputTask.Wait(1500))
                {
                    standardOutput = outputTask.Result;
                }
                if (errorTask.Wait(1500))
                {
                    standardError = errorTask.Result;
                }

                if (timedOut)
                {
                    errorMessage = "wallpaper64.exe -control getWallpaper timed out.";
                    return false;
                }
                if (process.ExitCode != 0)
                {
                    errorMessage = "wallpaper64.exe exited with code " + process.ExitCode.ToString(CultureInfo.InvariantCulture) + ".";
                }
                return true;
            }
            catch (Exception ex)
            {
                errorMessage = ex.Message;
                return false;
            }
            finally
            {
                try
                {
                    process.Dispose();
                }
                catch
                {
                }
            }
        }

        private static byte[] ReadAllBytes(Stream stream)
        {
            MemoryStream memory = new MemoryStream();
            byte[] buffer = new byte[4096];
            while (true)
            {
                int read = stream.Read(buffer, 0, buffer.Length);
                if (read <= 0)
                {
                    break;
                }
                memory.Write(buffer, 0, read);
            }
            return memory.ToArray();
        }

        private static string ExtractWallpaperPath(byte[] standardOutput)
        {
            if (standardOutput == null || standardOutput.Length == 0)
            {
                return null;
            }

            foreach (string decoded in DecodeCandidates(standardOutput))
            {
                string[] lines = decoded.Replace("\r\n", "\n").Replace('\r', '\n').Split('\n');
                foreach (string line in lines)
                {
                    string candidate = Unquote(RemoveBom(line.Trim()));
                    if (candidate.Length == 0)
                    {
                        continue;
                    }
                    if (!LooksLikeWindowsPath(candidate))
                    {
                        continue;
                    }
                    if (!File.Exists(candidate))
                    {
                        continue;
                    }
                    string extension = Path.GetExtension(candidate);
                    if (extension == null)
                    {
                        extension = "";
                    }
                    if (ImageExtensions.Contains(extension) ||
                        VideoExtensions.Contains(extension) ||
                        extension.Equals(".pkg", StringComparison.OrdinalIgnoreCase) ||
                        extension.Equals(".json", StringComparison.OrdinalIgnoreCase) ||
                        extension.Equals(".scene", StringComparison.OrdinalIgnoreCase) ||
                        extension.Equals(".html", StringComparison.OrdinalIgnoreCase) ||
                        extension.Equals(".htm", StringComparison.OrdinalIgnoreCase) ||
                        extension.Equals(".mkv", StringComparison.OrdinalIgnoreCase) ||
                        extension.Equals(".avi", StringComparison.OrdinalIgnoreCase) ||
                        extension.Equals(".wmv", StringComparison.OrdinalIgnoreCase) ||
                        extension.Equals(".flv", StringComparison.OrdinalIgnoreCase))
                    {
                        return candidate;
                    }
                }
            }
            return null;
        }

        private static IEnumerable<string> DecodeCandidates(byte[] bytes)
        {
            List<string> candidates = new List<string>();
            AddDecodedCandidate(candidates, bytes, new UTF8Encoding(false, true));
            AddDecodedCandidate(candidates, bytes, Encoding.UTF8);
            AddDecodedCandidate(candidates, bytes, Encoding.Default);
            try
            {
                AddDecodedCandidate(candidates, bytes, Encoding.GetEncoding(CultureInfo.CurrentCulture.TextInfo.OEMCodePage));
            }
            catch
            {
            }
            AddDecodedCandidate(candidates, bytes, Encoding.Unicode);
            return candidates;
        }

        private static void AddDecodedCandidate(List<string> list, byte[] bytes, Encoding encoding)
        {
            try
            {
                string decoded = encoding.GetString(bytes);
                foreach (string existing in list)
                {
                    if (string.Equals(existing, decoded, StringComparison.Ordinal))
                    {
                        return;
                    }
                }
                list.Add(decoded);
            }
            catch
            {
            }
        }

        private static string DescribeOutput(byte[] standardOutput, byte[] standardError)
        {
            string output = DecodeForLog(standardOutput);
            string error = DecodeForLog(standardError);
            return "stdout=[" + output + "] stderr=[" + error + "]";
        }

        private static string DecodeForLog(byte[] bytes)
        {
            if (bytes == null || bytes.Length == 0)
            {
                return "";
            }
            string text = Encoding.UTF8.GetString(bytes).Trim();
            if (text.Length > 800)
            {
                text = text.Substring(0, 800);
            }
            return text.Replace("\r", "\\r").Replace("\n", "\\n");
        }

        private static bool LooksLikeWindowsPath(string value)
        {
            if (string.IsNullOrEmpty(value))
            {
                return false;
            }
            if (value.StartsWith(@"\\", StringComparison.Ordinal))
            {
                return true;
            }
            return value.Length >= 3 &&
                   char.IsLetter(value[0]) &&
                   value[1] == ':' &&
                   (value[2] == '\\' || value[2] == '/');
        }

        private static string ReadWallpaperTitle(string mediaPath)
        {
            string fallback = Path.GetFileNameWithoutExtension(mediaPath);
            try
            {
                string directory = Path.GetDirectoryName(mediaPath);
                if (!string.IsNullOrEmpty(directory))
                {
                    string projectPath = Path.Combine(directory, "project.json");
                    if (File.Exists(projectPath))
                    {
                        string text = File.ReadAllText(projectPath, Encoding.UTF8);
                        Dictionary<string, object> project = Json.Deserialize<Dictionary<string, object>>(text);
                        string title = GetString(project, "title");
                        if (!string.IsNullOrWhiteSpace(title))
                        {
                            title = title.Trim().Replace("\r", " ").Replace("\n", " ");
                            if (title.Length > 200)
                            {
                                title = title.Substring(0, 200);
                            }
                            return title;
                        }
                    }
                }
            }
            catch
            {
            }

            if (string.IsNullOrEmpty(fallback))
            {
                return "Wallpaper Engine";
            }
            if (fallback.Length > 200)
            {
                fallback = fallback.Substring(0, 200);
            }
            return fallback;
        }

        private static string MakeVersion(string path)
        {
            FileInfo file = new FileInfo(path);
            return file.LastWriteTimeUtc.Ticks.ToString(CultureInfo.InvariantCulture) + "-" +
                   file.Length.ToString(CultureInfo.InvariantCulture);
        }

        private static string MakeMediaId(string path, string version)
        {
            return HashHex(path + "|" + version).Substring(0, 32);
        }

        private static string HashHex(string value)
        {
            using (SHA256 sha = SHA256.Create())
            {
                byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes(value));
                StringBuilder builder = new StringBuilder(hash.Length * 2);
                foreach (byte b in hash)
                {
                    builder.Append(b.ToString("x2", CultureInfo.InvariantCulture));
                }
                return builder.ToString();
            }
        }

        private static string CreateToken()
        {
            byte[] bytes = new byte[32];
            using (RNGCryptoServiceProvider provider = new RNGCryptoServiceProvider())
            {
                provider.GetBytes(bytes);
            }
            StringBuilder builder = new StringBuilder(bytes.Length * 2);
            foreach (byte b in bytes)
            {
                builder.Append(b.ToString("x2", CultureInfo.InvariantCulture));
            }
            return builder.ToString();
        }

        private static string RemoveBom(string value)
        {
            if (value == null)
            {
                return null;
            }
            return value.TrimStart('\uFEFF').Replace("\0", "");
        }

        private static string Unquote(string value)
        {
            if (value == null)
            {
                return null;
            }
            string result = value.Trim();
            if (result.Length >= 2 && result[0] == '"' && result[result.Length - 1] == '"')
            {
                result = result.Substring(1, result.Length - 2);
            }
            return result.Trim();
        }

        private static string GetString(Dictionary<string, object> dictionary, string key)
        {
            if (dictionary == null || !dictionary.ContainsKey(key))
            {
                return null;
            }
            object value = dictionary[key];
            if (value == null)
            {
                return null;
            }
            return Convert.ToString(value, CultureInfo.InvariantCulture);
        }

        private static string ReadNativeMessage()
        {
            byte[] lengthBytes = ReadExactly(_standardInput, 4);
            if (lengthBytes == null)
            {
                return null;
            }
            int length = BitConverter.ToInt32(lengthBytes, 0);
            if (length <= 0 || length > MaxNativeMessageBytes)
            {
                Log("invalid native message length: " + length.ToString(CultureInfo.InvariantCulture));
                return null;
            }
            byte[] messageBytes = ReadExactly(_standardInput, length);
            if (messageBytes == null)
            {
                return null;
            }
            return Encoding.UTF8.GetString(messageBytes);
        }

        private static byte[] ReadExactly(Stream stream, int count)
        {
            byte[] buffer = new byte[count];
            int offset = 0;
            while (offset < count)
            {
                int read = stream.Read(buffer, offset, count - offset);
                if (read <= 0)
                {
                    return null;
                }
                offset += read;
            }
            return buffer;
        }

        private static void SendNativeMessage(object message)
        {
            string json = Json.Serialize(message);
            byte[] bytes = Encoding.UTF8.GetBytes(json);
            byte[] lengthBytes = BitConverter.GetBytes(bytes.Length);
            _standardOutput.Write(lengthBytes, 0, lengthBytes.Length);
            _standardOutput.Write(bytes, 0, bytes.Length);
            _standardOutput.Flush();
        }

        private static string GetLocalAppDataDirectory()
        {
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "WallpaperSync");
        }

        private static void RotateLog()
        {
            try
            {
                if (File.Exists(_logPath) && new FileInfo(_logPath).Length > 512 * 1024)
                {
                    string previous = _logPath + ".old";
                    if (File.Exists(previous))
                    {
                        File.Delete(previous);
                    }
                    File.Move(_logPath, previous);
                }
            }
            catch
            {
            }
        }

        private static void Log(string message)
        {
            try
            {
                string line = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff", CultureInfo.InvariantCulture) + " " + message + Environment.NewLine;
                lock (LogLock)
                {
                    File.AppendAllText(_logPath, line, Encoding.UTF8);
                }
            }
            catch
            {
            }
        }
    }

    internal sealed class MediaServer
    {
        private TcpListener _listener;
        private readonly Func<string> _pathProvider;
        private readonly string _token;
        private Thread _acceptThread;
        private volatile bool _running;

        public int Port { get; private set; }

        public MediaServer(Func<string> pathProvider, string token)
        {
            _pathProvider = pathProvider;
            _token = token;
        }

        public void Start()
        {
            _listener = new TcpListener(IPAddress.Loopback, 0);
            _listener.Start();
            Port = ((IPEndPoint)_listener.LocalEndpoint).Port;
            _running = true;
            _acceptThread = new Thread(AcceptLoop);
            _acceptThread.IsBackground = true;
            _acceptThread.Name = "WallpaperSyncMedia";
            _acceptThread.Start();
        }

        public void Stop()
        {
            _running = false;
            try
            {
                if (_listener != null)
                {
                    _listener.Stop();
                }
            }
            catch
            {
            }
        }

        private void AcceptLoop()
        {
            while (_running)
            {
                TcpClient client = null;
                try
                {
                    client = _listener.AcceptTcpClient();
                }
                catch
                {
                    if (!_running)
                    {
                        break;
                    }
                    continue;
                }

                try
                {
                    ThreadPool.QueueUserWorkItem(delegate(object state)
                    {
                        HandleClient((TcpClient)state);
                    }, client);
                }
                catch
                {
                    try
                    {
                        client.Close();
                    }
                    catch
                    {
                    }
                }
            }
        }

        private void HandleClient(TcpClient client)
        {
            try
            {
                client.NoDelay = true;
                client.ReceiveTimeout = 10000;
                client.SendTimeout = 20000;
                using (client)
                using (NetworkStream stream = client.GetStream())
                {
                    string header = ReadHeaderBlock(stream);
                    if (string.IsNullOrEmpty(header))
                    {
                        return;
                    }

                    string normalized = header.Replace("\r\n", "\n").Replace('\r', '\n');
                    string[] lines = normalized.Split('\n');
                    if (lines.Length == 0)
                    {
                        return;
                    }

                    string[] requestParts = lines[0].Split(' ');
                    if (requestParts.Length < 3)
                    {
                        SendText(stream, 400, "Bad Request", "text/plain; charset=utf-8", "Bad Request");
                        return;
                    }

                    string method = requestParts[0];
                    string target = requestParts[1];

                    Dictionary<string, string> headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                    for (int i = 1; i < lines.Length; i++)
                    {
                        string line = lines[i];
                        if (line.Length == 0)
                        {
                            break;
                        }
                        int colon = line.IndexOf(':');
                        if (colon <= 0)
                        {
                            continue;
                        }
                        string name = line.Substring(0, colon).Trim();
                        string value = line.Substring(colon + 1).Trim();
                        headers[name] = value;
                    }

                    if (string.Equals(method, "OPTIONS", StringComparison.OrdinalIgnoreCase))
                    {
                        SendNoBody(stream, 204, "No Content", null);
                        return;
                    }

                    if (!string.Equals(method, "GET", StringComparison.OrdinalIgnoreCase) &&
                        !string.Equals(method, "HEAD", StringComparison.OrdinalIgnoreCase))
                    {
                        SendText(stream, 405, "Method Not Allowed", "text/plain; charset=utf-8", "Method Not Allowed");
                        return;
                    }

                    string path = target;
                    string query = "";
                    int queryIndex = target.IndexOf('?');
                    if (queryIndex >= 0)
                    {
                        path = target.Substring(0, queryIndex);
                        query = target.Substring(queryIndex + 1);
                    }

                    if (!string.Equals(path, "/media", StringComparison.Ordinal))
                    {
                        SendText(stream, 404, "Not Found", "text/plain; charset=utf-8", "Not Found");
                        return;
                    }

                    string suppliedToken = GetQueryParameter(query, "token");
                    if (!TokenEquals(suppliedToken, _token))
                    {
                        SendText(stream, 403, "Forbidden", "text/plain; charset=utf-8", "Forbidden");
                        return;
                    }

                    string mediaPath = _pathProvider();
                    if (string.IsNullOrEmpty(mediaPath) || !File.Exists(mediaPath))
                    {
                        SendText(stream, 404, "Not Found", "text/plain; charset=utf-8", "No current media");
                        return;
                    }

                    FileInfo fileInfo = new FileInfo(mediaPath);
                    string contentType = GetContentType(Path.GetExtension(mediaPath));
                    if (contentType == null)
                    {
                        SendText(stream, 415, "Unsupported Media Type", "text/plain; charset=utf-8", "Unsupported Media Type");
                        return;
                    }

                    long fileLength = fileInfo.Length;
                    long start = 0;
                    long end = fileLength - 1;
                    bool partial = false;
                    bool rangeValid = true;
                    string rangeHeader = GetHeader(headers, "Range");
                    if (!string.IsNullOrEmpty(rangeHeader))
                    {
                        rangeValid = ParseRange(rangeHeader, fileLength, out start, out end);
                        if (rangeValid)
                        {
                            partial = true;
                        }
                    }

                    if (!rangeValid)
                    {
                        string invalid = "HTTP/1.1 416 Range Not Satisfiable\r\n" +
                                         "Content-Range: bytes */" + fileLength.ToString(CultureInfo.InvariantCulture) + "\r\n" +
                                         "Content-Length: 0\r\n" +
                                         "Access-Control-Allow-Origin: *\r\n" +
                                         "Connection: close\r\n\r\n";
                        byte[] invalidBytes = Encoding.ASCII.GetBytes(invalid);
                        stream.Write(invalidBytes, 0, invalidBytes.Length);
                        return;
                    }

                    long contentLength = fileLength == 0 ? 0 : (end - start + 1);
                    StringBuilder response = new StringBuilder();
                    response.Append(partial ? "HTTP/1.1 206 Partial Content\r\n" : "HTTP/1.1 200 OK\r\n");
                    response.Append("Content-Type: ").Append(contentType).Append("\r\n");
                    response.Append("Content-Length: ").Append(contentLength.ToString(CultureInfo.InvariantCulture)).Append("\r\n");
                    response.Append("Accept-Ranges: bytes\r\n");
                    if (partial)
                    {
                        response.Append("Content-Range: bytes ")
                                .Append(start.ToString(CultureInfo.InvariantCulture))
                                .Append("-")
                                .Append(end.ToString(CultureInfo.InvariantCulture))
                                .Append("/")
                                .Append(fileLength.ToString(CultureInfo.InvariantCulture))
                                .Append("\r\n");
                    }
                    response.Append("Cache-Control: no-store\r\n");
                    response.Append("Access-Control-Allow-Origin: *\r\n");
                    response.Append("Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n");
                    response.Append("Access-Control-Allow-Headers: Range\r\n");
                    response.Append("Cross-Origin-Resource-Policy: cross-origin\r\n");
                    response.Append("X-Content-Type-Options: nosniff\r\n");
                    response.Append("Connection: close\r\n\r\n");

                    byte[] responseHeaderBytes = Encoding.ASCII.GetBytes(response.ToString());
                    stream.Write(responseHeaderBytes, 0, responseHeaderBytes.Length);

                    if (string.Equals(method, "HEAD", StringComparison.OrdinalIgnoreCase) || contentLength == 0)
                    {
                        stream.Flush();
                        return;
                    }

                    using (FileStream fileStream = new FileStream(mediaPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 65536, FileOptions.None))
                    {
                        fileStream.Seek(start, SeekOrigin.Begin);
                        byte[] buffer = new byte[131072];
                        long remaining = contentLength;
                        while (remaining > 0)
                        {
                            int wanted = (int)Math.Min((long)buffer.Length, remaining);
                            int read = fileStream.Read(buffer, 0, wanted);
                            if (read <= 0)
                            {
                                break;
                            }
                            stream.Write(buffer, 0, read);
                            remaining -= read;
                        }
                        stream.Flush();
                    }
                }
            }
            catch (IOException)
            {
            }
            catch (SocketException)
            {
            }
            catch (ObjectDisposedException)
            {
            }
            catch (Exception ex)
            {
                try
                {
                    File.AppendAllText(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "WallpaperSync", "host.log"),
                        DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff", CultureInfo.InvariantCulture) + " media error: " + ex.Message + Environment.NewLine,
                        Encoding.UTF8);
                }
                catch
                {
                }
            }
        }

        private static string ReadHeaderBlock(NetworkStream stream)
        {
            MemoryStream memory = new MemoryStream();
            byte[] buffer = new byte[4096];
            while (memory.Length < 32768)
            {
                int read = stream.Read(buffer, 0, buffer.Length);
                if (read <= 0)
                {
                    break;
                }
                memory.Write(buffer, 0, read);
                string text = Encoding.ASCII.GetString(memory.GetBuffer(), 0, (int)memory.Length);
                if (text.Contains("\r\n\r\n") || text.Contains("\n\n"))
                {
                    return text;
                }
            }
            return memory.Length == 0 ? null : Encoding.ASCII.GetString(memory.GetBuffer(), 0, (int)memory.Length);
        }

        private static void SendNoBody(NetworkStream stream, int status, string reason, string contentType)
        {
            StringBuilder builder = new StringBuilder();
            builder.Append("HTTP/1.1 ").Append(status.ToString(CultureInfo.InvariantCulture)).Append(" ").Append(reason).Append("\r\n");
            builder.Append("Content-Length: 0\r\n");
            builder.Append("Access-Control-Allow-Origin: *\r\n");
            builder.Append("Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n");
            builder.Append("Access-Control-Allow-Headers: Range\r\n");
            if (contentType != null)
            {
                builder.Append("Content-Type: ").Append(contentType).Append("\r\n");
            }
            builder.Append("Connection: close\r\n\r\n");
            byte[] bytes = Encoding.ASCII.GetBytes(builder.ToString());
            stream.Write(bytes, 0, bytes.Length);
        }

        private static void SendText(NetworkStream stream, int status, string reason, string contentType, string body)
        {
            byte[] bodyBytes = Encoding.UTF8.GetBytes(body ?? "");
            StringBuilder builder = new StringBuilder();
            builder.Append("HTTP/1.1 ").Append(status.ToString(CultureInfo.InvariantCulture)).Append(" ").Append(reason).Append("\r\n");
            builder.Append("Content-Type: ").Append(contentType).Append("\r\n");
            builder.Append("Content-Length: ").Append(bodyBytes.Length.ToString(CultureInfo.InvariantCulture)).Append("\r\n");
            builder.Append("Cache-Control: no-store\r\n");
            builder.Append("Access-Control-Allow-Origin: *\r\n");
            builder.Append("Connection: close\r\n\r\n");
            byte[] headerBytes = Encoding.ASCII.GetBytes(builder.ToString());
            stream.Write(headerBytes, 0, headerBytes.Length);
            if (bodyBytes.Length > 0)
            {
                stream.Write(bodyBytes, 0, bodyBytes.Length);
            }
            stream.Flush();
        }

        private static string GetQueryParameter(string query, string name)
        {
            if (string.IsNullOrEmpty(query))
            {
                return null;
            }
            string[] pairs = query.Split('&');
            foreach (string pair in pairs)
            {
                int equals = pair.IndexOf('=');
                string key = equals >= 0 ? pair.Substring(0, equals) : pair;
                string value = equals >= 0 ? pair.Substring(equals + 1) : "";
                if (string.Equals(key, name, StringComparison.Ordinal))
                {
                    try
                    {
                        return Uri.UnescapeDataString(value.Replace("+", " "));
                    }
                    catch
                    {
                        return value;
                    }
                }
            }
            return null;
        }

        private static string GetHeader(Dictionary<string, string> headers, string name)
        {
            string value;
            if (headers.TryGetValue(name, out value))
            {
                return value;
            }
            return null;
        }

        private static bool TokenEquals(string supplied, string expected)
        {
            if (supplied == null || expected == null || supplied.Length != expected.Length)
            {
                return false;
            }
            int difference = 0;
            for (int i = 0; i < supplied.Length; i++)
            {
                difference |= supplied[i] ^ expected[i];
            }
            return difference == 0;
        }

        private static bool ParseRange(string rangeHeader, long fileLength, out long start, out long end)
        {
            start = 0;
            end = fileLength - 1;
            if (fileLength <= 0 || rangeHeader == null)
            {
                return false;
            }

            string value = rangeHeader.Trim();
            if (!value.StartsWith("bytes=", StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }

            value = value.Substring(6).Trim();
            int comma = value.IndexOf(',');
            if (comma >= 0)
            {
                value = value.Substring(0, comma).Trim();
            }

            int dash = value.IndexOf('-');
            if (dash < 0)
            {
                return false;
            }

            string startText = value.Substring(0, dash).Trim();
            string endText = value.Substring(dash + 1).Trim();

            if (startText.Length == 0)
            {
                long suffix;
                if (!long.TryParse(endText, NumberStyles.None, CultureInfo.InvariantCulture, out suffix) || suffix <= 0)
                {
                    return false;
                }
                start = Math.Max(0, fileLength - suffix);
                end = fileLength - 1;
                return true;
            }

            if (!long.TryParse(startText, NumberStyles.None, CultureInfo.InvariantCulture, out start) || start < 0)
            {
                return false;
            }

            if (endText.Length == 0)
            {
                end = fileLength - 1;
            }
            else if (!long.TryParse(endText, NumberStyles.None, CultureInfo.InvariantCulture, out end) || end < 0)
            {
                return false;
            }

            if (start >= fileLength)
            {
                return false;
            }
            if (end >= fileLength)
            {
                end = fileLength - 1;
            }
            return start <= end;
        }

        private static string GetContentType(string extension)
        {
            if (string.IsNullOrEmpty(extension))
            {
                return null;
            }
            switch (extension.ToLowerInvariant())
            {
                case ".jpg":
                case ".jpeg":
                    return "image/jpeg";
                case ".png":
                case ".apng":
                    return "image/png";
                case ".gif":
                    return "image/gif";
                case ".webp":
                    return "image/webp";
                case ".bmp":
                    return "image/bmp";
                case ".avif":
                    return "image/avif";
                case ".mp4":
                case ".m4v":
                    return "video/mp4";
                case ".webm":
                    return "video/webm";
                case ".mov":
                    return "video/quicktime";
                default:
                    return null;
            }
        }
    }
}
