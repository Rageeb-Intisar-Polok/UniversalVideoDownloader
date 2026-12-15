using System.Buffers.Binary;
using System.Diagnostics;
using System.Text.Json;

const int MaxMessageSize = 1024 * 1024;

const string YtDlpPath = @"E:\UVD-Tools\yt-dlp\yt-dlp.exe";
const string FfmpegDirectory = @"E:\UVD-Tools\ffmpeg\bin";
const string DownloadDirectory = @"E:\UVD-Downloads";

using var input = Console.OpenStandardInput();
using var output = Console.OpenStandardOutput();

Directory.CreateDirectory(DownloadDirectory);

while (true)
{
    var header = new byte[4];

    int firstByte = input.ReadByte();

    if (firstByte == -1)
        break;

    header[0] = (byte)firstByte;

    try
    {
        input.ReadExactly(header, 1, 3);
    }
    catch (EndOfStreamException)
    {
        Console.Error.WriteLine("Incomplete message header.");
        break;
    }

    int messageLength = BinaryPrimitives.ReadInt32LittleEndian(header);

    if (messageLength <= 0 || messageLength > MaxMessageSize)
    {
        Console.Error.WriteLine($"Invalid message length: {messageLength}");
        break;
    }

    var payload = new byte[messageLength];

    try
    {
        input.ReadExactly(payload);
    }
    catch (EndOfStreamException)
    {
        Console.Error.WriteLine("Incomplete message payload.");
        break;
    }

    object response;

    try
    {
        using var document = JsonDocument.Parse(payload);
        var root = document.RootElement;

        if (root.ValueKind != JsonValueKind.Object ||
            !root.TryGetProperty("type", out var typeElement) ||
            typeElement.ValueKind != JsonValueKind.String)
        {
            response = new
            {
                success = false,
                error = "Invalid request. Expected a string type property."
            };
        }
        else
        {
            string? requestType = typeElement.GetString();

            response = requestType switch
            {
                "ping" => new
                {
                    success = true,
                    type = "pong",
                    message = "UVD Native Host is running."
                },

                "download" => DownloadVideo(root),

                _ => new
                {
                    success = false,
                    error = "Unsupported request type."
                }
            };
        }
    }
    catch (JsonException)
    {
        response = new
        {
            success = false,
            error = "Invalid JSON request."
        };
    }
    catch (Exception ex)
    {
        response = new
        {
            success = false,
            error = ex.Message
        };
    }

    byte[] responsePayload = JsonSerializer.SerializeToUtf8Bytes(response);
    var responseHeader = new byte[4];

    BinaryPrimitives.WriteInt32LittleEndian(
        responseHeader,
        responsePayload.Length
    );

    output.Write(responseHeader);
    output.Write(responsePayload);
    output.Flush();
}

static object DownloadVideo(JsonElement request)
{
    if (!File.Exists(YtDlpPath))
        throw new FileNotFoundException("yt-dlp executable was not found.", YtDlpPath);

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
        (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
    {
        throw new ArgumentException("Only HTTP and HTTPS URLs are supported.");
    }

    int maxHeight = 720;

    if (request.TryGetProperty("maxHeight", out var heightElement))
    {
        if (!heightElement.TryGetInt32(out maxHeight) ||
            maxHeight < 144 ||
            maxHeight > 4320)
        {
            throw new ArgumentException("maxHeight must be between 144 and 4320.");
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
        "--no-playlist",
        "--windows-filenames",
        "--js-runtimes", "node",
        "--ffmpeg-location", FfmpegDirectory,
        "--format", format,
        "--merge-output-format", "mp4",
        "--output", outputTemplate,
        "--print", "after_move:filepath",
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

    Task<string> stdoutTask = process.StandardOutput.ReadToEndAsync();
    Task<string> stderrTask = process.StandardError.ReadToEndAsync();

    if (!process.WaitForExit(30 * 60 * 1000))
    {
        process.Kill(entireProcessTree: true);
        throw new TimeoutException("Download exceeded the 30-minute time limit.");
    }

    Task.WaitAll(stdoutTask, stderrTask);

    string stdout = stdoutTask.Result;
    string stderr = stderrTask.Result;

    if (process.ExitCode != 0)
    {
        string details = stderr.Length > 3000
            ? stderr[^3000..]
            : stderr;

        throw new InvalidOperationException(
            $"yt-dlp failed with exit code {process.ExitCode}. {details}"
        );
    }

    string downloadedPath = stdout
        .Split(['\r', '\n'], StringSplitOptions.RemoveEmptyEntries)
        .LastOrDefault()?.Trim() ?? "";

    if (string.IsNullOrWhiteSpace(downloadedPath) ||
        !File.Exists(downloadedPath))
    {
        throw new IOException(
            "yt-dlp reported success, but the downloaded file could not be located."
        );
    }

    return new
    {
        success = true,
        type = "download_complete",
        filePath = downloadedPath,
        fileName = Path.GetFileName(downloadedPath),
        message = "Video downloaded successfully."
    };
}