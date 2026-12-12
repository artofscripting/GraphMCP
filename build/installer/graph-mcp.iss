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
#define CertName "Graph MCP (localhost)"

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
Source: "{#SourceDir}\graph-mcp-service.xml"; DestDir: "{app}"; Flags: ignoreversion; AfterInstall: ConfigureService
Source: "{#SourceDir}\README.md"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\Graph MCP gallery"; Filename: "{code:GetScheme}://localhost:{code:GetPort}/"
Name: "{autoprograms}\Graph MCP charts folder"; Filename: "{#DataDir}\charts"

[Run]
Filename: "{app}\{#ServiceExe}"; Parameters: "install"; Flags: runhidden waituntilterminated; StatusMsg: "Registering the Graph MCP service..."
Filename: "{app}\{#ServiceExe}"; Parameters: "start"; Flags: runhidden waituntilterminated; StatusMsg: "Starting the Graph MCP service..."
Filename: "{code:GetScheme}://localhost:{code:GetPort}/"; Description: "Open the chart gallery"; Flags: postinstall shellexec skipifsilent nowait unchecked

[UninstallRun]
Filename: "{app}\{#ServiceExe}"; Parameters: "stop"; Flags: runhidden waituntilterminated; RunOnceId: "StopGraphMCP"
Filename: "{app}\{#ServiceExe}"; Parameters: "uninstall"; Flags: runhidden waituntilterminated; RunOnceId: "RemoveGraphMCP"
; Remove the self-signed certificate from the machine's trusted roots (nothing happens if setup never put it there).
Filename: "{sys}\certutil.exe"; Parameters: "-delstore Root ""{#CertName}"""; Flags: runhidden waituntilterminated; RunOnceId: "UntrustGraphMCP"

; Charts and logs in {#DataDir} are kept on uninstall; the final page says where.

[Code]
var
  PortPage: TInputQueryWizardPage;
  EncryptPage: TInputOptionWizardPage;
  TlsPage: TInputOptionWizardPage;
  CertPage: TInputFileWizardPage;
  TlsFailed: Boolean;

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

function YesParam(Name, Default: String): Boolean;
var
  Value: String;
begin
  Value := Lowercase(ExpandConstant('{param:' + Name + '|' + Default + '}'));
  Result := (Value = 'yes') or (Value = 'true') or (Value = '1');
end;

function TlsOn: Boolean;
begin
  if Assigned(TlsPage) then
    Result := TlsPage.Values[0] and not TlsFailed
  else
    Result := GetPreviousData('Https', 'false') = 'true';
end;

function GetScheme(Param: String): String;
begin
  if TlsOn then Result := 'https' else Result := 'http';
end;

function OwnCert: Boolean;
begin
  Result := Assigned(CertPage) and (Trim(CertPage.Values[0]) <> '');
end;

// Only the self-signed certificate is added to the trusted roots: one you
// supply is presumably issued by a CA your machines already trust.
function TrustCert: Boolean;
begin
  Result := TlsOn and TlsPage.Values[1] and not OwnCert;
end;

function BoolText(Value: Boolean): String;
begin
  if Value then Result := 'true' else Result := 'false';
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

  TlsPage := CreateInputOptionPage(EncryptPage.ID, 'HTTPS',
    'Should the server use HTTPS?',
    'With HTTPS, clients connect to https://localhost:<port>/mcp. You can supply a certificate on the next page; ' +
    'otherwise setup makes a self-signed one for this computer (localhost, 127.0.0.1, ::1 and the computer name), valid for about two years.' + #13#10#13#10 +
    'A self-signed certificate is only accepted where it is trusted. Trusting it here adds it to this computer''s Trusted Root Certification Authorities, ' +
    'which browsers use. It cannot vouch for any other site. Node-based MCP clients need NODE_EXTRA_CA_CERTS or NODE_USE_SYSTEM_CA=1 as well (see README).',
    False, False);
  TlsPage.Add('Serve over HTTPS');
  TlsPage.Add('Trust the self-signed certificate on this computer');
  TlsPage.Values[0] := GetPreviousData('Https', 'false') = 'true';
  TlsPage.Values[1] := GetPreviousData('TrustCert', 'true') = 'true';
  // Unattended installs: /HTTPS=yes [/TRUSTCERT=no] [/CERT=file.crt /CERTKEY=file.key]
  if ExpandConstant('{param:HTTPS|}') <> '' then TlsPage.Values[0] := YesParam('HTTPS', 'no');
  if ExpandConstant('{param:TRUSTCERT|}') <> '' then TlsPage.Values[1] := YesParam('TRUSTCERT', 'yes');

  CertPage := CreateInputFilePage(TlsPage.ID, 'HTTPS certificate',
    'Use your own certificate? (optional)',
    'Leave both empty for a self-signed certificate. To use your own, choose the certificate and its private key as PEM files; ' +
    'the key must not have a passphrase. Setup copies them to ' + ExpandConstant('{#DataDir}') + ' (the key into the locked key folder). ' +
    'Leaving them empty on an upgrade keeps the certificate already installed.');
  CertPage.Add('Certificate (PEM, .crt / .pem):', 'Certificates|*.crt;*.pem;*.cer|All files|*.*', '.crt');
  CertPage.Add('Private key (PEM, .key / .pem):', 'Keys|*.key;*.pem|All files|*.*', '.key');
  CertPage.Values[0] := ExpandConstant('{param:CERT|}');
  CertPage.Values[1] := ExpandConstant('{param:CERTKEY|}');
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := Assigned(CertPage) and (PageID = CertPage.ID) and not TlsPage.Values[0];
end;

procedure RegisterPreviousData(PreviousDataKey: Integer);
begin
  SetPreviousData(PreviousDataKey, 'Port', GetPort(''));
  SetPreviousData(PreviousDataKey, 'EncryptCharts', GetEncrypt(''));
  SetPreviousData(PreviousDataKey, 'Https', BoolText(TlsOn));
  SetPreviousData(PreviousDataKey, 'TrustCert', BoolText(TlsPage.Values[1]));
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
  if Assigned(CertPage) and (CurPageID = CertPage.ID) then
  begin
    if (Trim(CertPage.Values[0]) = '') <> (Trim(CertPage.Values[1]) = '') then
    begin
      MsgBox('Choose both the certificate and its private key, or leave both empty for a self-signed certificate.', mbError, MB_OK);
      Result := False;
    end
    else if OwnCert and not (FileExists(Trim(CertPage.Values[0])) and FileExists(Trim(CertPage.Values[1]))) then
    begin
      MsgBox('The certificate or key file was not found.', mbError, MB_OK);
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

function RunHidden(FileName, Params: String): Integer;
begin
  if not Exec(FileName, Params, ExpandConstant('{app}'), SW_HIDE, ewWaitUntilTerminated, Result) then
    Result := -1;
end;

// Runs while the files are copied (after graph-mcp.exe): locks the key
// folder, puts the certificate in place, then writes the service settings.
procedure ConfigureService;
var
  FileName, KeyDir, CertFile, KeyFile: String;
  Raw: AnsiString;
  Xml: String;
begin
  KeyDir := ExpandConstant('{#DataDir}\key');
  CertFile := ExpandConstant('{#DataDir}\server.crt');
  KeyFile := KeyDir + '\server.key';
  TlsFailed := False;

  // The key folder drops inherited access (ProgramData lets every user read):
  // only SYSTEM, Administrators and the service account (LocalService) may open it.
  RunHidden(ExpandConstant('{sys}\icacls.exe'), '"' + KeyDir + '" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F *S-1-5-32-544:(OI)(CI)F *S-1-5-19:(OI)(CI)M');

  if TlsPage.Values[0] then
  begin
    if OwnCert then
    begin
      if not (FileCopy(Trim(CertPage.Values[0]), CertFile, False) and FileCopy(Trim(CertPage.Values[1]), KeyFile, False)) then
        TlsFailed := True;
    end;
    // Checks the pair (or makes a self-signed one) the way the service will.
    if not TlsFailed then
      TlsFailed := RunHidden(ExpandConstant('{app}\graph-mcp.exe'), 'make-cert --cert "' + CertFile + '" --key "' + KeyFile + '"') <> 0;
    if TlsFailed then
      SuppressibleMsgBox('The HTTPS certificate could not be set up (the certificate and key may not match, or the key has a passphrase). ' +
        'The service will use plain HTTP for now. Run setup again to retry.', mbError, MB_OK, IDOK);
  end;
  // Drop any copy trusted by an earlier install, then trust the current one if asked.
  RunHidden(ExpandConstant('{sys}\certutil.exe'), '-delstore Root "{#CertName}"');
  if TrustCert then
    RunHidden(ExpandConstant('{sys}\certutil.exe'), '-addstore Root "' + CertFile + '"');

  FileName := ExpandConstant('{app}\graph-mcp-service.xml');
  if LoadStringFromFile(FileName, Raw) then
  begin
    // The file (plain ASCII) ships with 8555, http and the options off.
    Xml := String(Raw);
    StringChangeEx(Xml, '<env name="PORT" value="8555" />', '<env name="PORT" value="' + GetPort('') + '" />', True);
    StringChangeEx(Xml, 'http://localhost:8555/mcp', GetScheme('') + '://localhost:' + GetPort('') + '/mcp', True);
    StringChangeEx(Xml, '<env name="ENCRYPT_CHARTS" value="false" />', '<env name="ENCRYPT_CHARTS" value="' + GetEncrypt('') + '" />', True);
    StringChangeEx(Xml, '<env name="TLS" value="false" />', '<env name="TLS" value="' + BoolText(TlsOn) + '" />', True);
    SaveStringToFile(FileName, AnsiString(Xml), False);
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if (CurUninstallStep = usPostUninstall) and DirExists(ExpandConstant('{#DataDir}')) and not UninstallSilent then
    MsgBox('Saved charts, logs, the HTTPS certificate and the encryption key (if any) were kept in ' + ExpandConstant('{#DataDir}') + '. Delete that folder to remove them.', mbInformation, MB_OK);
end;
