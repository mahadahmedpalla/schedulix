import type { FC } from "react";
import { Sparkles } from "lucide-react";
import { useAuth } from "../context/AuthContext.tsx";
import "./Header.css";

interface HeaderProps {
    aiOpen?: boolean;
    onToggleAi?: () => void;
}

export const Header: FC<HeaderProps> = ({ aiOpen, onToggleAi }) => {
    const { user, role } = useAuth();

    return (
        <header className="dashboard-header">
            {/* Search */}
            <div className="header-search-container">
                <div className="search-input-wrapper">
                    <span className="material-symbols-outlined search-icon">search</span>
                    <input
                        type="text"
                        placeholder="Search events, subjects, tasks..."
                        className="header-search-input"
                    />
                </div>
            </div>

            {/* Actions */}
            <div className="header-actions">
                {user && onToggleAi && (
                    <button
                        type="button"
                        onClick={onToggleAi}
                        className={`header-ai-toggle ${aiOpen ? "active" : ""}`}
                        title={aiOpen ? "Hide Schedulix AI sidebar" : "Open Schedulix AI sidebar"}
                    >
                        <Sparkles size={15} />
                        <span>AI Agent</span>
                        <span className="header-ai-dot" />
                    </button>
                )}

                <button className="icon-btn" title="Notifications">
                    <span className="material-symbols-outlined">notifications</span>
                </button>

                <div className="user-profile-dropdown">
                    <div className="user-avatar-small">
                        <span className="material-symbols-outlined">person</span>
                    </div>
                    <span className="material-symbols-outlined dropdown-icon">expand_more</span>

                    {/* Tooltip-style info for role */}
                    {role === "admin" && (
                        <div className="header-admin-tag">Admin</div>
                    )}
                    {role === "super_admin" && (
                        <div className="header-admin-tag">Super Admin</div>
                    )}
                </div>
            </div>
        </header>
    );
};
