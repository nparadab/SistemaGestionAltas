import { useCallback, useEffect, useMemo, useState } from 'react';

const emptyCompany = { name: '', address: '', phone: '', email: '' };
const emptyClient = { rut: '', nombre: '', descripcion: '', direccion: '', telefono: '', email: '' };
const emptyContract = { cliente_id: '', titulo: '', descripcion: '', fecha_inicio: '', fecha_termino: '' };

async function request(path, { token, ...options } = {}) {
  const headers = new Headers(options.headers || {});
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (options.body && !(options.body instanceof FormData)) headers.set('Content-Type', 'application/json');
  const response = await fetch(apiUrl(path), { ...options, headers });
  if (response.status === 204) return null;
  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json() : await response.text();
  if (!response.ok) {
    const error = new Error(data?.error || `Solicitud fallida (${response.status})`);
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

function errorText(error) {
  return error instanceof Error ? error.message : 'Ocurrió un error inesperado';
}

function apiUrl(path) {
  if (typeof path !== 'string' || !path.startsWith('/api/')) {
    throw new Error('Ruta API no permitida');
  }
  const url = new URL(path, window.location.origin);
  if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/')) {
    throw new Error('Ruta API no permitida');
  }
  return url;
}

export default function App() {
  const [token, setToken] = useState(() => sessionStorage.getItem('atlas_token') || '');
  const [user, setUser] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem('atlas_user') || 'null'); } catch { return null; }
  });
  const [companies, setCompanies] = useState([]);
  const [pendingLogin, setPendingLogin] = useState(null);
  const [alert, setAlert] = useState('');
  const [activeTab, setActiveTab] = useState('clients');
  const [highContrast, setHighContrast] = useState(false);
  const [busy, setBusy] = useState(false);

  const [clients, setClients] = useState([]);
  const [clientTotal, setClientTotal] = useState(0);
  const [clientPage, setClientPage] = useState(1);
  const [clientSearch, setClientSearch] = useState('');
  const [clientForm, setClientForm] = useState(null);
  const [contracts, setContracts] = useState([]);
  const [contractClientFilter, setContractClientFilter] = useState('');
  const [contractForm, setContractForm] = useState(null);
  const [users, setUsers] = useState([]);
  const [auditEvents, setAuditEvents] = useState([]);
  const [companyFormOpen, setCompanyFormOpen] = useState(false);
  const [registerOpen, setRegisterOpen] = useState(false);
  const [registerForm, setRegisterForm] = useState({ username: '', email: '', password: '', company: emptyCompany });
  const [newUser, setNewUser] = useState({ username: '', email: '', password: '', role: 'Editor' });

  const api = useCallback((path, options = {}) => request(path, { token, ...options }), [token]);
  const companyId = user?.company_id;
  const isAdmin = user?.role === 'Administrador';

  const loadClients = useCallback(async (page = 1, search = '') => {
    if (!token || !companyId) return;
    const query = new URLSearchParams({ page: String(page), page_size: '10', search });
    const result = await api(`/api/empresas/${companyId}/clients?${query}`);
    setClients(result.items);
    setClientTotal(result.total);
    setClientPage(result.page);
  }, [api, companyId, token]);

  const loadContracts = useCallback(async () => {
    if (!token) return;
    const query = contractClientFilter ? `?cliente_id=${encodeURIComponent(contractClientFilter)}` : '';
    setContracts(await api(`/api/contratos${query}`));
  }, [api, contractClientFilter, token]);

  const loadUsers = useCallback(async () => {
    if (!token || !companyId || !isAdmin) return;
    setUsers(await api(`/api/empresas/${companyId}/users`));
  }, [api, companyId, isAdmin, token]);

  const loadCompanies = useCallback(async () => {
    if (!token) return;
    setCompanies(await api('/api/companies'));
  }, [api, token]);

  const loadAudit = useCallback(async () => {
    if (!token || !isAdmin) return;
    setAuditEvents(await api('/api/auditoria'));
  }, [api, isAdmin, token]);

  const reload = useCallback(async () => {
    setAlert('');
    try {
      await Promise.all([loadClients(1, clientSearch), loadContracts(), loadUsers(), loadAudit(), loadCompanies()]);
    } catch (error) {
      setAlert(errorText(error));
    }
  }, [clientSearch, loadAudit, loadClients, loadCompanies, loadContracts, loadUsers]);

  useEffect(() => {
    document.body.classList.toggle('high-contrast', highContrast);
    document.body.setAttribute('data-high-contrast', String(highContrast));
  }, [highContrast]);

  useEffect(() => {
    if (token && user) reload();
  }, [reload, token, user]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadClients(1, clientSearch).catch(error => setAlert(errorText(error)));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [clientSearch, loadClients]);

  const login = async (credentials, companyChoice) => {
    setBusy(true);
    setAlert('');
    try {
      const body = { username: credentials.username, password: credentials.password };
      if (companyChoice) body.company_id = companyChoice;
      const result = await request('/api/auth/login', { method: 'POST', body: JSON.stringify(body) });
      setToken(result.token);
      setUser(result.user);
      setCompanies(result.companies);
      sessionStorage.setItem('atlas_token', result.token);
      sessionStorage.setItem('atlas_user', JSON.stringify(result.user));
      setPendingLogin(null);
      setActiveTab('clients');
      setAlert('');
    } catch (error) {
      if (error.status === 409 && Array.isArray(error.data?.companies)) {
        setCompanies(error.data.companies);
        setPendingLogin(credentials);
        setAlert('Esta cuenta pertenece a más de una empresa. Selecciona la empresa e inicia sesión nuevamente.');
      } else {
        setPendingLogin(null);
        setAlert(errorText(error));
      }
    } finally {
      setBusy(false);
    }
  };

  const submitLogin = async event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const credentials = { username: String(form.get('username')).trim(), password: String(form.get('password')) };
    setPendingLogin(credentials);
    await login(credentials);
  };

  const handleRegister = async event => {
    event.preventDefault();
    setBusy(true);
    setAlert('');
    try {
      await request('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify(registerForm)
      });
      setRegisterOpen(false);
      await login({ username: registerForm.username, password: registerForm.password });
    } catch (error) {
      setAlert(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const logout = async () => {
    let logoutWarning = '';
    try {
      if (token) await api('/api/auth/logout', { method: 'POST' });
    } catch (error) {
      logoutWarning = `La sesión local se cerró, pero el servidor no confirmó la revocación: ${errorText(error)}`;
    }
    sessionStorage.removeItem('atlas_token');
    sessionStorage.removeItem('atlas_user');
    setToken('');
    setUser(null);
    setClients([]);
    setContracts([]);
    setUsers([]);
    setAuditEvents([]);
    setPendingLogin(null);
    setAlert(logoutWarning);
  };

  const changeCompany = async event => {
    const selected = event.target.value;
    if (!selected || Number(selected) === Number(companyId)) return;
    const password = window.prompt('Vuelve a ingresar tu contraseña para cambiar de empresa:');
    if (!password) {
      event.target.value = String(companyId);
      return;
    }
    await login({ username: user.username, password }, selected);
  };

  const submitCompany = async event => {
    event.preventDefault();
    setBusy(true);
    try {
      const form = new FormData(event.currentTarget);
      const company = Object.fromEntries(form.entries());
      await api('/api/companies', { method: 'POST', body: JSON.stringify(company) });
      setCompanyFormOpen(false);
      setAlert('Empresa creada. Cierra sesión e inicia nuevamente para seleccionar la nueva empresa.');
      setCompanies(await api('/api/companies'));
    } catch (error) {
      setAlert(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const saveClient = async event => {
    event.preventDefault();
    setBusy(true);
    try {
      const form = new FormData(event.currentTarget);
      const payload = Object.fromEntries(form.entries());
      const editing = clientForm?.id;
      await api(`/api/empresas/${companyId}/clients${editing ? `/${editing}` : ''}`, {
        method: editing ? 'PUT' : 'POST',
        body: JSON.stringify(payload)
      });
      setClientForm(null);
      await loadClients(clientPage, clientSearch);
      setAlert(editing ? 'Cliente actualizado.' : 'Cliente creado.');
    } catch (error) {
      setAlert(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const deleteClient = async client => {
    if (!window.confirm(`¿Desactivar al cliente ${client.nombre}?`)) return;
    try {
      await api(`/api/empresas/${companyId}/clients/${client.id}`, { method: 'DELETE' });
      await loadClients(clientPage, clientSearch);
      setAlert('Cliente desactivado; la acción quedó auditada.');
    } catch (error) {
      setAlert(errorText(error));
    }
  };

  const saveContract = async event => {
    event.preventDefault();
    setBusy(true);
    try {
      const payload = Object.fromEntries(new FormData(event.currentTarget).entries());
      const editing = contractForm?.id;
      await api(`/api/contratos${editing ? `/${editing}` : ''}`, {
        method: editing ? 'PUT' : 'POST',
        body: JSON.stringify(payload)
      });
      setContractForm(null);
      await loadContracts();
      setAlert(editing ? 'Contrato actualizado.' : 'Contrato creado.');
    } catch (error) {
      setAlert(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const uploadDocument = async (contractId, file) => {
    if (!file) return;
    const form = new FormData();
    form.append('documento', file);
    try {
      await api(`/api/contratos/${contractId}/documentos`, { method: 'POST', body: form });
      await loadContracts();
      setAlert('Documento subido y asociado de forma privada.');
    } catch (error) {
      setAlert(errorText(error));
    }
  };

  const downloadDocument = async contractId => {
    try {
      const response = await fetch(apiUrl(`/api/contratos/${contractId}/documento`), {
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!response.ok) {
        const result = await response.json();
        throw new Error(result.error || 'No se pudo descargar el documento');
      }
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement('a');
      anchor.href = url;
      const disposition = response.headers.get('content-disposition') || '';
      const encodedName = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
      anchor.download = encodedName ? decodeURIComponent(encodedName) : 'documento';
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      setAlert(errorText(error));
    }
  };

  const shareDocument = async contractId => {
    try {
      const result = await api(`/api/contratos/${contractId}/share`, { method: 'POST' });
      await navigator.clipboard.writeText(result.url);
      setAlert(`Enlace de solo lectura copiado. Vence ${new Date(result.expires_at).toLocaleString()}.`);
    } catch (error) {
      setAlert(errorText(error));
    }
  };

  const revokeShares = async contractId => {
    try {
      const result = await api(`/api/contratos/${contractId}/share`, { method: 'DELETE' });
      setAlert(`Se revocaron ${result.revoked} enlace(s).`);
    } catch (error) {
      setAlert(errorText(error));
    }
  };

  const addUser = async event => {
    event.preventDefault();
    try {
      await api(`/api/empresas/${companyId}/users`, { method: 'POST', body: JSON.stringify(newUser) });
      setNewUser({ username: '', email: '', password: '', role: 'Editor' });
      await loadUsers();
      setAlert('Usuario agregado a la empresa y auditado.');
    } catch (error) {
      setAlert(errorText(error));
    }
  };

  const updateUserRole = async (target, role) => {
    try {
      await api(`/api/empresas/${companyId}/users/${target.id}`, { method: 'PUT', body: JSON.stringify({ role }) });
      await loadUsers();
      setAlert('Rol actualizado.');
    } catch (error) {
      setAlert(errorText(error));
    }
  };

  const removeUser = async target => {
    if (!window.confirm(`¿Quitar a ${target.username} de esta empresa?`)) return;
    try {
      await api(`/api/empresas/${companyId}/users/${target.id}`, { method: 'DELETE' });
      await loadUsers();
      setAlert('Membresía eliminada.');
    } catch (error) {
      setAlert(errorText(error));
    }
  };

  const visibleTabs = useMemo(() => [
    { id: 'clients', label: 'Clientes' },
    { id: 'contracts', label: 'Contratos' },
    ...(isAdmin ? [{ id: 'users', label: 'Usuarios' }, { id: 'audit', label: 'Auditoría' }] : [])
  ], [isAdmin]);

  if (!token || !user) {
    return (
      <main className="auth-page">
        <section id="login-section" className="card auth-card" aria-labelledby="login-title">
          <div className="brand"><span className="brand-mark">A</span><div><h1>Sistema Atlas</h1><p>Gestión de empresas, clientes y contratos</p></div></div>
          <h2 id="login-title">Iniciar sesión</h2>
          {alert && <p id="login-alert" className="alert error" role="alert">{alert}</p>}
          {pendingLogin && alert.includes('más de una empresa') && (
            <form onSubmit={event => {
              event.preventDefault();
              const selected = new FormData(event.currentTarget).get('company_id');
              login(pendingLogin, selected);
            }}>
              <label htmlFor="company-choice">Empresa</label>
              <select id="company-choice" name="company_id" required>
                <option value="">Selecciona una empresa</option>
                {companies.map(company => <option key={company.id} value={company.id}>{company.name} — {company.role}</option>)}
              </select>
              <button className="primary" type="submit" disabled={busy}>Continuar</button>
            </form>
          )}
          {!pendingLogin && (
            <form id="form-login" onSubmit={submitLogin}>
              <label htmlFor="input-username">Usuario o correo</label>
              <input id="input-username" name="username" autoComplete="username" required />
              <label htmlFor="input-password">Contraseña</label>
              <input id="input-password" name="password" type="password" autoComplete="current-password" required />
              <button className="primary" type="submit" disabled={busy}>Ingresar</button>
            </form>
          )}
          <button id="btn-toggle-register" className="link-button" type="button" onClick={() => { setRegisterOpen(!registerOpen); setAlert(''); }}>
            {registerOpen ? 'Ya tengo una cuenta' : 'Crear empresa y cuenta administradora'}
          </button>
          {registerOpen && (
            <form id="form-register" className="form-grid" onSubmit={handleRegister}>
              <h3>Crear empresa y administrador inicial</h3>
              <label>Nombre de usuario<input id="register-username" required value={registerForm.username} onChange={event => setRegisterForm({ ...registerForm, username: event.target.value })} /></label>
              <label>Correo de usuario<input id="register-email" type="email" required value={registerForm.email} onChange={event => setRegisterForm({ ...registerForm, email: event.target.value })} /></label>
              <label>Contraseña (12+ caracteres)<input id="register-password" type="password" required minLength="12" value={registerForm.password} onChange={event => setRegisterForm({ ...registerForm, password: event.target.value })} /></label>
              {['name', 'address', 'phone', 'email'].map(field => (
                <label key={field}>{({ name: 'Empresa', address: 'Dirección', phone: 'Teléfono', email: 'Correo empresa' })[field]}
                  <input id={`register-company-${field}`} required type={field === 'email' ? 'email' : 'text'} value={registerForm.company[field]}
                    onChange={event => setRegisterForm({ ...registerForm, company: { ...registerForm.company, [field]: event.target.value } })} />
                </label>
              ))}
              <button className="primary" type="submit" disabled={busy}>Registrar</button>
            </form>
          )}
          <p className="note">La primera cuenta queda como Administrador. No hay credenciales de demostración habilitadas por defecto.</p>
        </section>
      </main>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand"><span className="brand-mark">A</span><div><h1>Sistema Atlas</h1><p>Gestión empresarial</p></div></div>
        <div className="account-controls">
          <button className="secondary" id="btn-toggle-contrast" type="button" onClick={() => setHighContrast(value => !value)} aria-pressed={highContrast}>
            {highContrast ? 'Contraste normal' : 'Alto contraste'}
          </button>
          {companies.length > 1 && <label className="company-select">Empresa
            <select value={companyId} onChange={changeCompany} aria-label="Cambiar empresa">
              {companies.map(company => <option key={company.id} value={company.id}>{company.name}</option>)}
            </select>
          </label>}
          <span id="user-display">{user.username}</span><span id="badge-role" className="role">{user.role}</span>
          <button id="btn-logout" className="secondary" type="button" onClick={logout}>Cerrar sesión</button>
        </div>
      </header>
      <main id="app-section" className="content">
        <div className="welcome"><div><p className="eyebrow">{user.company_name}</p><h2>Panel de gestión</h2></div>
          {isAdmin && <button className="secondary" type="button" onClick={() => setCompanyFormOpen(value => !value)}>+ Nueva empresa</button>}
        </div>
        {companyFormOpen && <form className="inline-form" onSubmit={submitCompany}>
          <h3>Crear empresa vinculada a tu cuenta</h3>
          <label>Nombre<input name="name" required maxLength="160" /></label>
          <label>Dirección<input name="address" required maxLength="240" /></label>
          <label>Teléfono<input name="phone" required maxLength="32" /></label>
          <label>Correo<input name="email" required type="email" maxLength="254" /></label>
          <button className="primary" type="submit" disabled={busy}>Crear empresa</button>
        </form>}
        {alert && <div className="alert" role="status"><span>{alert}</span><button type="button" aria-label="Cerrar mensaje" onClick={() => setAlert('')}>×</button></div>}
        <nav className="tabs" role="tablist" aria-label="Secciones del sistema">
          {visibleTabs.map(tab => <button key={tab.id} type="button" role="tab" aria-selected={activeTab === tab.id}
            className={activeTab === tab.id ? 'tab active' : 'tab'} onClick={() => setActiveTab(tab.id)}>{tab.label}</button>)}
        </nav>

        {activeTab === 'clients' && <section className="panel" role="tabpanel" aria-labelledby="tab-clients">
          <div className="panel-heading"><div><h2>Clientes</h2><p>Busca, administra y revisa clientes de la empresa activa.</p></div>
            <div className="toolbar"><label htmlFor="client-search">Buscar cliente</label>
              <input id="client-search" value={clientSearch} onChange={event => setClientSearch(event.target.value)} placeholder="Nombre, RUT o correo" />
              <button id="btn-new-client" className="primary" type="button" disabled={!isAdmin} onClick={() => setClientForm({ ...emptyClient })}>Nuevo cliente</button>
            </div>
          </div>
          {clientForm && <form className="form-grid" onSubmit={saveClient}>
            <h3>{clientForm.id ? 'Editar cliente' : 'Crear cliente'}</h3>
            <label>RUT<input name="rut" required defaultValue={clientForm.rut} /></label>
            <label>Nombre / razón social<input name="nombre" required maxLength="160" defaultValue={clientForm.nombre} /></label>
            <label>Descripción<input name="descripcion" maxLength="500" defaultValue={clientForm.descripcion} /></label>
            <label>Dirección<input name="direccion" maxLength="240" defaultValue={clientForm.direccion} /></label>
            <label>Teléfono<input name="telefono" maxLength="32" defaultValue={clientForm.telefono} /></label>
            <label>Correo de contacto<input name="email" type="email" maxLength="254" defaultValue={clientForm.email} /></label>
            <div className="form-actions"><button className="primary" type="submit" disabled={busy}>Guardar</button><button type="button" className="secondary" onClick={() => setClientForm(null)}>Cancelar</button></div>
          </form>}
          <div className="table-wrap"><table id="table-clients"><thead><tr><th>RUT</th><th>Cliente</th><th>Contacto</th><th>Estado</th><th>Acciones</th></tr></thead>
            <tbody id="tbody-clients">{clients.map(client => <tr key={client.id}><td>{client.rut}</td><td><strong>{client.name}</strong><small>{client.description}</small></td>
              <td>{client.email || '—'}<small>{client.phone}</small></td><td>{client.active ? 'Activo' : 'Inactivo'}</td>
              <td className="row-actions"><button className="secondary" type="button" onClick={() => { setContractClientFilter(String(client.id)); setActiveTab('contracts'); }}>Contratos</button>
                {isAdmin && <><button className="secondary" type="button" onClick={() => setClientForm({ id: client.id, rut: client.rut, nombre: client.name, descripcion: client.description, direccion: client.address, telefono: client.phone, email: client.email })}>Editar</button>
                  <button className="danger" type="button" onClick={() => deleteClient({ ...client, nombre: client.name })}>Desactivar</button></>}</td></tr>)}
              {!clients.length && <tr><td colSpan="5">No hay clientes para mostrar.</td></tr>}</tbody>
          </table></div>
          <div className="pagination"><span>{clientTotal} cliente(s)</span><div>
            <button className="secondary" type="button" disabled={clientPage <= 1} onClick={() => loadClients(clientPage - 1, clientSearch)}>Anterior</button>
            <span>Página {clientPage} de {Math.max(1, Math.ceil(clientTotal / 10))}</span>
            <button className="secondary" type="button" disabled={clientPage >= Math.ceil(clientTotal / 10)} onClick={() => loadClients(clientPage + 1, clientSearch)}>Siguiente</button>
          </div></div>
        </section>}

        {activeTab === 'contracts' && <section className="panel" role="tabpanel">
          <div className="panel-heading"><div><h2>Contratos y documentos</h2><p>Los enlaces compartidos son de solo lectura, revocables y vencen en 24 horas.</p>
            {contractClientFilter && <p>Filtrado por cliente seleccionado. <button className="link-button" type="button" onClick={() => setContractClientFilter('')}>Mostrar todos</button></p>}</div>
            <button id="btn-new-contract" className="primary" type="button" disabled={!isAdmin} onClick={() => setContractForm({ ...emptyContract })}>Nuevo contrato</button>
          </div>
          {contractForm && <form className="form-grid" onSubmit={saveContract}>
            <h3>{contractForm.id ? 'Editar contrato' : 'Crear contrato'}</h3>
            <label>Cliente<select name="cliente_id" required defaultValue={contractForm.cliente_id}>{clients.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
            <label>Título<input name="titulo" required maxLength="180" defaultValue={contractForm.titulo} /></label>
            <label>Descripción<input name="descripcion" maxLength="1000" defaultValue={contractForm.descripcion} /></label>
            <label>Inicio<input name="fecha_inicio" type="date" required defaultValue={contractForm.fecha_inicio?.slice(0, 10)} /></label>
            <label>Término<input name="fecha_termino" type="date" required defaultValue={contractForm.fecha_termino?.slice(0, 10)} /></label>
            <div className="form-actions"><button className="primary" type="submit" disabled={busy}>Guardar</button><button type="button" className="secondary" onClick={() => setContractForm(null)}>Cancelar</button></div>
          </form>}
          <div className="table-wrap"><table id="table-contracts"><thead><tr><th>Cliente / contrato</th><th>Vigencia</th><th>Estado</th><th>Documento</th><th>Acciones</th></tr></thead>
            <tbody id="tbody-contracts">{contracts.map(contract => <tr key={contract.id}>
              <td><strong>{contract.titulo}</strong><small>{contract.cliente_nombre}</small></td>
              <td>{contract.fecha_inicio} — {contract.fecha_termino}</td><td><span className={`status ${contract.estado}`}>{contract.estado}</span></td>
              <td>{contract.documento_nombre ? <button className="link-button" type="button" onClick={() => downloadDocument(contract.id)}>Descargar {contract.documento_nombre}</button> : 'Sin documento'}
                {isAdmin && <label className="file-control">Subir/reemplazar archivo<input type="file" accept=".pdf,.doc,.docx,.ppt,.pptx,.jpg,.jpeg,.png" onChange={event => uploadDocument(contract.id, event.target.files[0])} /></label>}</td>
              <td className="row-actions">{isAdmin && <><button className="secondary" type="button" onClick={() => setContractForm({ id: contract.id, cliente_id: contract.cliente_id, titulo: contract.titulo, descripcion: contract.descripcion, fecha_inicio: contract.fecha_inicio, fecha_termino: contract.fecha_termino })}>Editar</button>
                <button className="secondary" type="button" disabled={!contract.documento_nombre} onClick={() => shareDocument(contract.id)}>Compartir</button>
                <button className="danger" type="button" onClick={() => revokeShares(contract.id)}>Revocar enlaces</button></>}</td>
            </tr>)}{!contracts.length && <tr><td colSpan="5">No hay contratos para mostrar.</td></tr>}</tbody>
          </table></div>
        </section>}

        {activeTab === 'users' && isAdmin && <section className="panel" role="tabpanel">
          <div className="panel-heading"><div><h2>Usuarios y roles</h2><p>Las cuentas pueden pertenecer a varias empresas. El último administrador no se puede quitar.</p></div></div>
          <form className="form-grid compact" onSubmit={addUser}>
            <h3>Agregar usuario</h3>
            <label>Usuario<input required value={newUser.username} onChange={event => setNewUser({ ...newUser, username: event.target.value })} /></label>
            <label>Correo global<input required type="email" value={newUser.email} onChange={event => setNewUser({ ...newUser, email: event.target.value })} /></label>
            <label>Contraseña inicial<input required type="password" minLength="12" value={newUser.password} onChange={event => setNewUser({ ...newUser, password: event.target.value })} /></label>
            <label>Rol<select value={newUser.role} onChange={event => setNewUser({ ...newUser, role: event.target.value })}><option>Editor</option><option>Administrador</option></select></label>
            <button className="primary" type="submit">Agregar</button>
          </form>
          <div className="table-wrap"><table><thead><tr><th>Usuario</th><th>Correo</th><th>Rol</th><th>Acciones</th></tr></thead><tbody>
            {users.map(target => <tr key={target.id}><td>{target.username}</td><td>{target.email}</td><td>
              <select aria-label={`Rol para ${target.username}`} value={target.role} onChange={event => updateUserRole(target, event.target.value)} disabled={target.id === user.id}>
                <option>Administrador</option><option>Editor</option></select></td>
              <td><button className="danger" type="button" disabled={target.id === user.id} onClick={() => removeUser(target)}>Quitar de empresa</button></td></tr>)}
          </tbody></table></div>
        </section>}

        {activeTab === 'audit' && isAdmin && <section className="panel" role="tabpanel">
          <div className="panel-heading"><div><h2>Bitácora de auditoría</h2><p>Eventos append-only con encadenamiento de hashes; validar además operación y permisos de base de datos.</p></div>
            <button className="secondary" type="button" onClick={loadAudit}>Actualizar</button></div>
          <div className="table-wrap"><table><thead><tr><th>Fecha</th><th>Usuario</th><th>Acción</th><th>Recurso</th><th>IP</th><th>Detalles</th></tr></thead>
            <tbody>{auditEvents.map(event => <tr key={event.id}><td>{new Date(event.fecha).toLocaleString()}</td><td>{event.username}</td><td>{event.accion}</td><td>{event.recurso}</td><td>{event.ip}</td><td><code>{JSON.stringify(event.detalles)}</code></td></tr>)}</tbody>
          </table></div>
        </section>}
      </main>
      <footer>Atlas · Datos aislados por empresa · Los indicadores técnicos no equivalen a certificación legal.</footer>
    </div>
  );
}
