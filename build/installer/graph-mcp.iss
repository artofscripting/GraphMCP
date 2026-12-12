; Inno Setup script for graph-mcp: installs the single executable and runs
; it as a Windows service through WinSW. Built by build/build.mjs, which
; passes AppVersion, SourceDir (out\app) and OutputDir (out\setup).

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SourceDir
  #define SourceDir "..\..\out\app"
#endif
#ifndef OutputDir
  #define OutputDir "..\..\out\setup"
#endif

#define AppName "Graph MCP Server"
#define ServiceExe "graph-mcp-service.exe"
#define DataDir "{commonappdata}\GraphMCP"

[Setup]
; Keep this AppId for every version so upgrades replace the installed copy.
AppId={{FEF49164-E6BB-4556-B19E-48BAE64FDD48}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
DefaultDirName={autopf}\Graph MCP
DisableProgramGroupPage=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir={#OutputDir}
OutputBaseFilename=GraphMCP-Setup-{#AppVersion}
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName={#AppName}
UninstallDisplayIcon={app}\graph-mcp.exe
CloseApplications=no
SetupLogging=yes

[Dirs]
; The service runs as LocalService: it may write charts and logs here only.
Name: "{#DataDir}"; Permissions: service-modify
Name: "{#DataDir}\charts"; Permissions: service-modify
Name: "{#DataDir}\logs"; Permissions: service-modify
Name: "{#DataDir}\key"

[Files]
Source: "{#SourceDir}\graph-mcp.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceDir}\native\*"; DestDir: "{app}\native"; Flags: ignoreversion
Source: "{#SourceDir}\{#ServiceExe}"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceDir}\graph-mcp-service.xml"; DestDir: "{app}"; Flags: ignoreversion; AfterInstall: WriteServicePort
Source: "{#SourceDir}\README.md"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\Graph MCP gallery"; Filename: "http://localhost:{code:GetPort}/"
Name: "{autoprograms}\Graph MCP charts folder"; Filename: "{#DataDir}\charts"

[Run]
; The key folder drops inherited access (ProgramData lets every user read):
; only SYSTEM, Administrators and the service account (LocalService) may open it.
Filename: "{sys}\icacls.exe"; Parameters: """{#DataDir}\key"" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F *S-1-5-19:(OI)(CI)M"; Flags: runhidden waituntilterminated; StatusMsg: "Securing the key folder..."
Filename: "{app}\{#ServiceExe}"; Parameters: "install"; Flags: runhidden waituntilterminated; StatusMsg: "Registering the Graph MCP service..."
Filename: "{app}\{#ServiceExe}"; Parameters: "start"; Flags: runhidden waituntilterminated; StatusMsg: "Starting the Graph MCP service..."
Filename: "http://localhost:{code:GetPort}/"; Description: "Open the chart gallery"; Flags: postinstall shellexec skipifsilent nowait unchecked

[UninstallRun]
Filename: "{app}\{#ServiceExe}"; Parameters: "stop"; Flags: runhidden waituntilterminated; RunOnceId: "StopGraphMCP"
Filename: "{app}\{#ServiceExe}"; Parameters: "uninstall"; Flags: runhidden waituntilterminated; RunOnceId: "RemoveGraphMCP"

; Charts and logs in {#DataDir} are kept on uninstall; the final page says where.

[Code]
var
  PortPage: TInputQueryWizardPage;
  EncryptPage: TInputOptionWizardPage;

function GetPort(Param: String): String;
begin
  if Assigned(PortPage) then
    Result := Trim(PortPage.Values[0])
  else
    Result := GetPreviousData('Port', '8555');
end;

function GetEncrypt(Param: String): String;
begin
  if Assigned(EncryptPage) then
  begin
    if EncryptPage.Values[0] then Result := 'true' else Result := 'false';
  end
  else
    Result := GetPreviousData('EncryptCharts', 'false');
end;

procedure InitializeWizard;
var
  Param: String;
begin
  PortPage := CreateInputQueryPage(wpSelectDir, 'Server port',
    'Which port should the MCP server listen on?',
    'The server listens on this machine only (127.0.0.1). MCP clients connect to http://localhost:<port>/mcp.');
  PortPage.Add('Port:', False);
  PortPage.Values[0] := GetPreviousData('Port', '8555');

  EncryptPage := CreateInputOptionPage(PortPage.ID, 'Stored charts',
    'Should charts be encrypted on disk?',
    'Charts are saved in ' + ExpandConstant('{#DataDir}\charts') + '. Encrypted, they can only be read through the server (or with the key). ' +
    'The key is created at first start in ' + ExpandConstant('{#DataDir}\key') + ', which only the service and administrators can open. Back it up: without it, encrypted charts are lost.',
    False, False);
  EncryptPage.Add('Encrypt charts saved on disk (AES-256-GCM)');
  EncryptPage.Values[0] := GetPreviousData('EncryptCharts', 'false') = 'true';
  // Unattended installs: setup.exe /VERYSILENT /ENCRYPT=yes (or /ENCRYPT=no).
  Param := Lowercase(ExpandConstant('{param:ENCRYPT|}'));
  if Param <> '' then
    EncryptPage.Values[0] := (Param = 'yes') or (Param = 'true') or (Param = '1');
end;

procedure RegisterPreviousData(PreviousDataKey: Integer);
begin
  SetPreviousData(PreviousDataKey, 'Port', GetPort(''));
  SetPreviousData(PreviousDataKey, 'EncryptCharts', GetEncrypt(''));
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Port: Integer;
begin
  Result := True;
  if CurPageID = PortPage.ID then
  begin
    Port := StrToIntDef(Trim(PortPage.Values[0]), -1);
    if (Port < 1) or (Port > 65535) then
    begin
      MsgBox('Enter a port number from 1 to 65535.', mbError, MB_OK);
      Result := False;
    end;
  end;
end;

// An upgrade stops and removes the old service first, so the files can be
// replaced and the new configuration (port) is registered fresh.
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
  Wrapper: String;
begin
  Result := '';
  Wrapper := ExpandConstant('{app}\{#ServiceExe}');
  if FileExists(Wrapper) then
  begin
    Exec(Wrapper, 'stop', ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, Code);
    Exec(Wrapper, 'uninstall', ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, Code);
  end;
end;

procedure WriteServicePort;
var
  FileName: String;
  Raw: AnsiString;
  Xml: String;
begin
  FileName := ExpandConstant('{app}\graph-mcp-service.xml');
  if LoadStringFromFile(FileName, Raw) then
  begin
    // The file (plain ASCII) ships with 8555 filled in; swap in the chosen port.
    Xml := String(Raw);
    StringChangeEx(Xml, '<env name="PORT" value="8555" />', '<env name="PORT" value="' + GetPort('') + '" />', True);
    StringChangeEx(Xml, 'localhost:8555/mcp', 'localhost:' + GetPort('') + '/mcp', True);
    StringChangeEx(Xml, '<env name="ENCRYPT_CHARTS" value="false" />', '<env name="ENCRYPT_CHARTS" value="' + GetEncrypt('') + '" />', True);
    SaveStringToFile(FileName, AnsiString(Xml), False);
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if (CurUninstallStep = usPostUninstall) and DirExists(ExpandConstant('{#DataDir}')) and not UninstallSilent then
    MsgBox('Saved charts, logs and the encryption key (if any) were kept in ' + ExpandConstant('{#DataDir}') + '. Delete that folder to remove them.', mbInformation, MB_OK);
end;
