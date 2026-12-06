// Manifest di Windows di entrambi gli eseguibili (Tauri ne mette uno solo per tutti): quello predefinito di Tauri
// (Common Controls 6) più consoleAllocationPolicy «detached». Con questa, da Windows 11 24H2, hexagon.exe aperto
// con doppio clic o da un collegamento non crea la finestra del terminale; da cmd o PowerShell usa la loro console.
// Vale solo per i programmi da console: hexagon-gui di rilascio (finestra) la ignora. Windows più vecchi la ignorano.
const MANIFEST: &str = r#"<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <dependency>
    <dependentAssembly>
      <assemblyIdentity
        type="win32"
        name="Microsoft.Windows.Common-Controls"
        version="6.0.0.0"
        processorArchitecture="*"
        publicKeyToken="6595b64144ccf1df"
        language="*"
      />
    </dependentAssembly>
  </dependency>
  <application xmlns="urn:schemas-microsoft-com:asm.v3">
    <windowsSettings>
      <consoleAllocationPolicy xmlns="http://schemas.microsoft.com/SMI/2024/WindowsSettings">detached</consoleAllocationPolicy>
    </windowsSettings>
  </application>
</assembly>
"#;

fn main() {
    let windows = tauri_build::WindowsAttributes::new().app_manifest(MANIFEST);
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows)).expect("tauri-build");
}
