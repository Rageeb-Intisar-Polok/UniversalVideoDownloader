using System.Buffers.Binary;
using System.Diagnostics;
using System.Globalization;
using System.Text.Json;

internal static class Program
{
    private const int MaxMessageSize = 1024 * 1024;

    private const string YtDlpPath =
        @"E:\UVD-Tools\yt-dlp\yt-dlp.exe";

    private const string FfmpegDirectory =
        @"E:\UVD-Tools\ffmpeg\bin";

    private const string DownloadDirectory =
        @"E:\UVD-Downloads";

    private const string ProgressPrefix = "UVD_PROGRESS:";

    private static async Task<int> Main()
    {
        using var input = Console.OpenStandardInput();
        using var output = Console.OpenStandardOutput();

        Directory.CreateDirectory(DownloadDirectory);

        while (true)
        {
            byte[]? payload = await ReadMessageAsync(input);

            if (payload is null)
                break;

            try
            {
                using var document = JsonDocument.Parse(payload);
                var root = document.RootElement;

                if (root.ValueKind != JsonValueKind.Object ||
                    !root.TryGetProperty("type", out var typeElement) ||
                    typeElement.ValueKind != JsonValueKind.String)
                {
                    await WriteMessageAsync(output, new
                    {
                        success = false,
                        type = "error",
                        error = "Invalid request. Expected a string type property."
                    });

                    continue;
                }

                string? requestType = typeElement.GetString();

                switch (requestType)
                {
                    case "ping":
                        await WriteMessageAsync(output, new
                        {
                            success = true,
                            type = "pong",
                            message = "UVD Native Host is running."
                        });
                        break;

                    case "download":
                        try
                        {
                            await DownloadVideoAsync(root, output);
                        }
                        catch (Exception ex)
                        {
                            await WriteMessageAsync(output, new
                            {
                                success = false,
                                type = "download_error",
                                error = ex.Message
                            });
                        }
                        break;

                    default:
                        await WriteMessageAsync(output, new
                        {
                            success = false,
                            type = "error",
                            error = "Unsupported request type."
                        });
                        break;
                }
            }
            catch (JsonException)
            {
                await WriteMessageAsync(output, new
                {
                    success = false,
                    type = "error",
                    error = "Invalid JSON request."
                });
            }
            catch (Exception ex)
            {
                await WriteMessageAsync(output, new
                {
                    success = false,
                    type = "error",
                    error = ex.Message
                });
            }
        }

        return 0;
    }

    private static async Task<byte[]?> ReadMessageAsync(Stream input)
    {
        var header = new byte[4];

        int firstByte = input.ReadByte();

        if (firstByte == -1)
            return null;

        header[0] = (byte)firstByte;

        try
        {
            await input.ReadExactlyAsync(header.AsMemory(1, 3));
        }
        catch (EndOfStreamException)
        {
            throw new IOException("Incomplete native messaging header.");
        }

        int messageLength =
            BinaryPrimitives.ReadInt32LittleEndian(header);

        if (messageLength <= 0 || messageLength > MaxMessageSize)
            throw new IOException("Invalid native messaging message length.");

        var payload = new byte[messageLength];

        try
        {
            await input.ReadExactlyAsync(payload);
        }
        catch (EndOfStreamException)
        {
            throw new IOException("Incomplete native messaging payload.");
        }

        return payload;
    }

    private static async Task WriteMessageAsync(
        Stream output,
        object message)
    {
        byte[] payload = JsonSerializer.SerializeToUtf8Bytes(message);

        if (payload.Length > MaxMessageSize)
            throw new IOException("Native messaging response is too large.");

        var header = new byte[4];

        BinaryPrimitives.WriteInt32LittleEndian(
            header,
            payload.Length
        );

        await output.WriteAsync(header);
        await output.WriteAsync(payload);
        await output.FlushAsync();
    }

    private static async Task DownloadVideoAsync(
        JsonElement request,
        Stream output)
    {
        if (!File.Exists(YtDlpPath))
            throw new FileNotFoundException("yt-dlp executable was not found.");

        if (!File.Exists(Path.Combine(FfmpegDirectory, "ffmpeg.exe")))
            throw new FileNotFoundException("FFmpeg executable was not found.");

        if (!request.TryGetProperty("url", out var urlElement) ||
            urlElement.ValueKind != JsonValueKind.String)
        {
            throw new ArgumentException("A video URL is required.");
        }

        string? urlText = urlElement.GetString();

        if (string.IsNullOrWhiteSpace(urlText) || urlText.Length > 8192)
            throw new ArgumentException("The video URL is empty or too long.");

        if (!Uri.TryCreate(urlText, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttp &&
             uri.Scheme != Uri.UriSchemeHttps))
        {
            throw new ArgumentException(
                "Only HTTP and HTTPS URLs are supported."
            );
        }

        int maxHeight = 720;

        if (request.TryGetProperty("maxHeight", out var heightElement))
        {
            if (!heightElement.TryGetInt32(out maxHeight) ||
                maxHeight < 144 ||
                maxHeight > 4320)
            {
                throw new ArgumentException(
                    "maxHeight must be between 144 and 4320."
                );
            }
        }

        string format =
            $"bv*[height<={maxHeight}][vcodec^=avc1]+ba[acodec^=mp4a]" +
            $"/b[height<={maxHeight}][vcodec^=avc1][acodec^=mp4a]" +
            $"/bv*[height<={maxHeight}]+ba/b[height<={maxHeight}]";

        var startInfo = new ProcessStartInfo
        {
            FileName = YtDlpPath,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        };

        string outputTemplate = Path.Combine(
            DownloadDirectory,
            "%(title).180B [%(id)s].%(ext)s"
        );

        string[] arguments =
        [
            "--ignore-config",
            "--no-playlist",
            "--windows-filenames",
            "--js-runtimes", "node",
            "--ffmpeg-location", FfmpegDirectory,
            "--format", format,
            "--merge-output-format", "mp4",
            "--output", outputTemplate,
            "--print", "after_move:filepath",
            "--newline",
            "--progress",
            "--progress-template",
            "download:UVD_PROGRESS:%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s",
            "--no-warnings",
            uri.AbsoluteUri
        ];

        foreach (string argument in arguments)
            startInfo.ArgumentList.Add(argument);

        using var process = new Process
        {
            StartInfo = startInfo
        };

        if (!process.Start())
            throw new InvalidOperationException("Could not start yt-dlp.");

        Task<string> stderrTask =
            process.StandardError.ReadToEndAsync();

        Task<string> stdoutTask =
            ReadStandardOutputAsync(process.StandardOutput, output);

        using var timeout = new CancellationTokenSource(
            TimeSpan.FromMinutes(30)
        );

        try
        {
            await process.WaitForExitAsync(timeout.Token);
        }
        catch (OperationCanceledException)
        {
            process.Kill(entireProcessTree: true);
            await process.WaitForExitAsync();

            await Task.WhenAll(stdoutTask, stderrTask);

            throw new TimeoutException(
                "Download exceeded the 30-minute time limit."
            );
        }

        string downloadedPath = await stdoutTask;
        string stderr = await stderrTask;

        if (process.ExitCode != 0)
        {
            string details = stderr.Length > 3000
                ? stderr[^3000..]
                : stderr;

            throw new InvalidOperationException(
                $"yt-dlp failed with exit code {process.ExitCode}. {details}"
            );
        }

        if (string.IsNullOrWhiteSpace(downloadedPath) ||
            !File.Exists(downloadedPath))
        {
            throw new IOException(
                "yt-dlp reported success, but the downloaded file could not be located."
            );
        }

        await WriteMessageAsync(output, new
        {
            success = true,
            type = "download_complete",
            filePath = downloadedPath,
            fileName = Path.GetFileName(downloadedPath),
            message = "Video downloaded successfully."
        });
    }

    private static async Task<string> ReadStandardOutputAsync(
        StreamReader reader,
        Stream output)
    {
        string downloadedPath = "";

        while (await reader.ReadLineAsync() is { } line)
        {

            if (line.StartsWith(
                ProgressPrefix,
                StringComparison.Ordinal))
            {
                await SendProgressAsync(
                    output,
                    line[ProgressPrefix.Length..]
                );

                continue;
            }

            if (!string.IsNullOrWhiteSpace(line) &&
                !line.StartsWith("[", StringComparison.Ordinal))
            {
                downloadedPath = line.Trim();
            }
        }

        return downloadedPath;
    }

    private static async Task SendProgressAsync(
        Stream output,
        string progressText)
    {
        string[] parts = progressText.Split('|');

        if (parts.Length != 3)
            return;

        string percentText = parts[0].Trim().TrimEnd('%');

        if (!double.TryParse(
            percentText,
            NumberStyles.Float,
            CultureInfo.InvariantCulture,
            out double percent))
        {
            return;
        }

        percent = Math.Clamp(percent, 0, 100);

        string speed = parts[1].Trim();
        string etaText = parts[2].Trim();

        string? eta = string.Equals(
            etaText,
            "NA",
            StringComparison.OrdinalIgnoreCase
        ) ? null : etaText;

        await WriteMessageAsync(output, new
        {
            success = true,
            type = "download_progress",
            percent,
            speed,
            eta
        });
    }
}